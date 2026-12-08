import unittest
from verify_mock_gateway import canonical, sign, verify


class GatewaySignatureTests(unittest.TestCase):
    def test_integer_vnd_and_canonical_order(self):
        self.assertEqual(canonical({"providerRef": "abc", "amount": 190000}), "amount=190000&providerRef=abc")

    def test_encoding(self):
        self.assertEqual(canonical({"x": "a b*~"}), "x=a+b%2A~")

    def test_valid_signature_and_tampering(self):
        signed = sign({"amount": 190000, "providerRef": "abc"}, "test-secret")
        self.assertTrue(verify(signed, "test-secret"))
        self.assertFalse(verify({**signed, "amount": 190001}, "test-secret"))
        self.assertFalse(verify(signed, "wrong-secret"))
        self.assertFalse(verify({"amount": 190000}, "test-secret"))


if __name__ == "__main__":
    unittest.main()
