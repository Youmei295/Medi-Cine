import hashlib
import hmac
import io
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qsl, urlsplit

import verify_vnpay_sandbox as vnp


class SandboxVerificationTest(unittest.TestCase):
    config = vnp.Config("TESTVNP1", b"test-only signing key", return_url="http://localhost:5173/payment-return")
    now = datetime(2026, 11, 20, 10, 0, tzinfo=vnp.VN_TIME)

    def digest(self, message):
        return hmac.new(self.config.secret, message.encode(), hashlib.sha512).hexdigest()

    def test_config_defaults_to_official_querydr_and_rejects_other_checkout_hosts(self):
        with TemporaryDirectory() as directory, patch.dict(vnp.os.environ, {}, clear=True):
            path = Path(directory) / ".env"
            settings = (
                "VNP_TMN_CODE=TESTVNP1\nVNP_HASH_SECRET='test-only signing key'\n"
                "VNP_RETURN_URL=http://localhost:5173/payment-return\n"
            )
            for payment_url in (vnp.PAYMENT_URL, vnp.MERCHANT_PAYMENT_URL):
                path.write_text(settings + f"VNP_URL={payment_url}\n", encoding="utf-8")
                config = vnp.load_config(path)
                self.assertEqual(config.payment_url, payment_url)
                self.assertEqual(config.query_url, vnp.QUERYDR_URL)
            with patch.dict(vnp.os.environ, {"VNP_URL": "https://example.invalid/paymentv2/vpcpay.html"}):
                with self.assertRaisesRegex(vnp.VerificationError, "Sandbox checkout endpoint"):
                    vnp.load_config(path)

    def test_checkout_signs_encoded_query_and_integer_vnd(self):
        url = vnp.checkout(self.config, "BE02TEST", 5000, self.now, "127.0.0.1")
        query = urlsplit(url).query
        data, _, signature = query.rpartition("&vnp_SecureHash=")
        self.assertEqual(signature, self.digest(data))
        self.assertIn("vnp_OrderInfo=Medi-Cine+Sandbox+BE02TEST", data)
        self.assertIn("vnp_ReturnUrl=http%3A%2F%2Flocalhost%3A5173%2Fpayment-return", data)
        fields = dict(parse_qsl(data))
        self.assertEqual(fields["vnp_Amount"], "500000")
        self.assertEqual(fields["vnp_CreateDate"], "20261120100000")
        self.assertEqual(fields["vnp_ExpireDate"], "20261120101500")

    def test_ipn_accepts_signed_fields_and_rejects_tampering(self):
        data = (
            "vnp_Amount=500000&vnp_OrderInfo=Demo+%7E%21&vnp_ResponseCode=00"
            "&vnp_TmnCode=TESTVNP1&vnp_TransactionNo=1001&vnp_TransactionStatus=00&vnp_TxnRef=BE02TEST"
        )
        query = data + "&vnp_SecureHash=" + self.digest(data)
        evidence = vnp.verify_ipn(self.config, query, "BE02TEST", 5000)
        self.assertEqual(evidence["fingerprint"], hashlib.sha256(data.encode()).hexdigest())
        self.assertEqual(evidence["transaction_status"], "00")
        with self.assertRaisesRegex(vnp.VerificationError, "signature mismatch"):
            vnp.verify_ipn(self.config, query.replace("1001", "1002"), "BE02TEST", 5000)
        with self.assertRaisesRegex(vnp.VerificationError, "amount mismatch"):
            vnp.verify_ipn(self.config, query, "BE02TEST", 6000)
        with self.assertRaisesRegex(vnp.VerificationError, "reference mismatch"):
            vnp.verify_ipn(self.config, query, "BE02OTHER", 5000)
        with self.assertRaisesRegex(vnp.VerificationError, "Duplicate field"):
            vnp.verify_ipn(self.config, query + "&vnp_TxnRef=BE02TEST", "BE02TEST", 5000)

    def test_browser_return_reports_verified_data_without_marking_it_as_ipn(self):
        data = (
            "vnp_Amount=500000&vnp_ResponseCode=00&vnp_TmnCode=TESTVNP1"
            "&vnp_TransactionNo=1001&vnp_TransactionStatus=00&vnp_TxnRef=BE02TEST"
        )
        url = self.config.return_url + "?" + data + "&vnp_SecureHash=" + self.digest(data)
        evidence = vnp.verify_browser_return(self.config, url, "BE02TEST", 5000)
        self.assertEqual(evidence["source"], "browser_return")
        self.assertTrue(evidence["signature_verified"])
        self.assertEqual(evidence["transaction_status"], "00")
        with self.assertRaisesRegex(vnp.VerificationError, "Input must be the full browser return URL"):
            vnp.verify_browser_return(self.config, "Get-Clipboard | python verify-return", "BE02TEST", 5000)
        with self.assertRaisesRegex(vnp.VerificationError, "does not match VNP_RETURN_URL"):
            vnp.verify_browser_return(self.config, url.replace("localhost", "example.invalid"), "BE02TEST", 5000)

    def test_querydr_signs_ordered_fields_and_verifies_response(self):
        request = vnp.query_request(self.config, "BE02TEST", "20261120095900", self.now, "127.0.0.1")
        expected = (
            request["vnp_RequestId"] + "|2.1.0|querydr|TESTVNP1|BE02TEST|20261120095900"
            "|20261120100000|127.0.0.1|Medi-Cine Sandbox query BE02TEST"
        )
        self.assertEqual(request["vnp_SecureHash"], self.digest(expected))
        request_with_number = vnp.query_request(
            self.config, "BE02TEST", "20261120095900", self.now, "127.0.0.1", "1001"
        )
        self.assertEqual(request_with_number["vnp_TransactionNo"], "1001")
        self.assertEqual(request_with_number["vnp_SecureHash"],
                         self.digest(expected.replace(request["vnp_RequestId"], request_with_number["vnp_RequestId"], 1)))
        with self.assertRaisesRegex(vnp.VerificationError, "malformed VNPAY transaction number"):
            vnp.query_request(self.config, "BE02TEST", "20261120095900", self.now, "127.0.0.1", "abc")
        with self.assertRaisesRegex(vnp.VerificationError, "unsigned response code 99"):
            vnp.verify_query_response(self.config, {"vnp_ResponseCode": "99"}, "BE02TEST", 5000)
        response = {
            "vnp_ResponseId": "123", "vnp_Command": "querydr", "vnp_ResponseCode": "00",
            "vnp_Message": "Success", "vnp_TmnCode": "TESTVNP1", "vnp_TxnRef": "BE02TEST",
            "vnp_Amount": "500000", "vnp_BankCode": "NCB", "vnp_PayDate": "20261120100000",
            "vnp_TransactionNo": "1001", "vnp_TransactionType": "01",
            "vnp_TransactionStatus": "00", "vnp_OrderInfo": "Test",
        }
        data = "123|querydr|00|Success|TESTVNP1|BE02TEST|500000|NCB|20261120100000|1001|01|00|Test||"
        response["vnp_SecureHash"] = self.digest(data)
        self.assertEqual(vnp.verify_query_response(self.config, response, "BE02TEST", 5000), {
            "response_code": "00", "transaction_status": "00", "provider_transaction_no": "1001",
        })
        with self.assertRaisesRegex(vnp.VerificationError, "amount mismatch"):
            vnp.verify_query_response(self.config, response, "BE02TEST", 6000)
        response["vnp_TransactionStatus"] = "02"
        with self.assertRaisesRegex(vnp.VerificationError, "signature mismatch"):
            vnp.verify_query_response(self.config, response, "BE02TEST", 5000)

    def test_querydr_uses_verified_ipn_transaction_number(self):
        data = (
            "vnp_Amount=500000&vnp_ResponseCode=00&vnp_TmnCode=TESTVNP1"
            "&vnp_TransactionNo=1001&vnp_TransactionStatus=00&vnp_TxnRef=BE02TEST"
        )
        with TemporaryDirectory() as directory:
            ipn = Path(directory) / "ipn.txt"
            ipn.write_text(data + "&vnp_SecureHash=" + self.digest(data), encoding="utf-8")
            args = [
                "verify_vnpay_sandbox.py", "querydr", "--ref", "BE02TEST",
                "--created", "20261120095900", "--amount", "5000", "--ipn-input", str(ipn),
            ]
            with (
                patch.object(vnp, "load_config", return_value=self.config),
                patch.object(vnp, "send_query") as send_query,
                patch.object(vnp, "verify_query_response", return_value={
                    "provider_transaction_no": "1001", "transaction_status": "00",
                }),
                patch.object(vnp.sys, "stdout", new_callable=io.StringIO) as output,
                patch.object(vnp.sys, "stderr", new_callable=io.StringIO) as errors,
                patch.object(vnp.sys, "argv", args),
            ):
                self.assertEqual(vnp.main(), 0)
                self.assertEqual(send_query.call_args.args[1]["vnp_TransactionNo"], "1001")
                self.assertTrue(vnp.json.loads(output.getvalue())["ipn_matches"])
                send_query.reset_mock()
                with patch.object(vnp.sys, "argv", args + ["--transaction-no", "1002"]):
                    self.assertEqual(vnp.main(), 1)
                self.assertIn("IPN and --transaction-no disagree", errors.getvalue())
                ipn.write_text(data, encoding="utf-8")
                self.assertEqual(vnp.main(), 1)
                self.assertIn("Missing or malformed VNPAY signature", errors.getvalue())
                send_query.assert_not_called()


if __name__ == "__main__":
    unittest.main()
