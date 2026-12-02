"""BE-02 command-line verification for the VNPAY Sandbox."""

import argparse
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


SANDBOX = "https://sandbox.vnpayment.vn"
MERCHANT_SANDBOX = "https://sandbox.vnpaytest.vn"
CHECKOUT_PATH = "/paymentv2/vpcpay.html"
PAYMENT_URL = SANDBOX + CHECKOUT_PATH
MERCHANT_PAYMENT_URL = MERCHANT_SANDBOX + CHECKOUT_PATH
QUERYDR_URL = SANDBOX + "/merchant_webapi/api/transaction"
VN_TIME = timezone(timedelta(hours=7))
DATE_FORMAT = "%Y%m%d%H%M%S"
SIGNATURE_FIELDS = {"vnp_SecureHash", "vnp_SecureHashType"}
QUERY_REQUEST_FIELDS = (
    "vnp_RequestId", "vnp_Version", "vnp_Command", "vnp_TmnCode", "vnp_TxnRef",
    "vnp_TransactionDate", "vnp_CreateDate", "vnp_IpAddr", "vnp_OrderInfo",
)
QUERY_RESPONSE_FIELDS = (
    "vnp_ResponseId", "vnp_Command", "vnp_ResponseCode", "vnp_Message", "vnp_TmnCode",
    "vnp_TxnRef", "vnp_Amount", "vnp_BankCode", "vnp_PayDate", "vnp_TransactionNo",
    "vnp_TransactionType", "vnp_TransactionStatus", "vnp_OrderInfo",
    "vnp_PromotionCode", "vnp_PromotionAmount",
)


class VerificationError(ValueError):
    """A diagnostic safe to show without printing configuration or payloads."""


@dataclass(frozen=True)
class Config:
    merchant: str
    secret: bytes = field(repr=False)
    payment_url: str = PAYMENT_URL
    return_url: str = ""
    query_url: str = QUERYDR_URL


def load_config(path: Path) -> Config:
    names = {"VNP_TMN_CODE", "VNP_HASH_SECRET", "VNP_URL", "VNP_RETURN_URL", "VNP_QUERYDR_URL"}
    values = {}
    if path.is_file():
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            key, separator, value = line.strip().removeprefix("export ").partition("=")
            key = key.strip()
            if separator and key in names:
                value = re.split(r"\s+#", value.strip(), maxsplit=1)[0].strip()
                if len(value) >= 2 and value[0] in {"'", '"'} and value[-1] == value[0]:
                    value = value[1:-1]
                values[key] = value
    values.update({name: os.environ[name] for name in names if name in os.environ})
    for name in sorted(names - {"VNP_QUERYDR_URL"}):
        if not values.get(name):
            raise VerificationError(f"Missing {name}")
    if not re.fullmatch(r"[A-Za-z0-9]{8}", values["VNP_TMN_CODE"]):
        raise VerificationError("VNP_TMN_CODE must contain eight alphanumeric characters")
    payment_url = values["VNP_URL"]
    query_url = values.get("VNP_QUERYDR_URL") or QUERYDR_URL
    if payment_url not in {PAYMENT_URL, MERCHANT_PAYMENT_URL}:
        raise VerificationError("VNP_URL must use a supported VNPAY Sandbox checkout endpoint")
    if query_url != QUERYDR_URL:
        raise VerificationError("VNP_QUERYDR_URL must use the documented VNPAY Sandbox QueryDr endpoint")
    return_url = values["VNP_RETURN_URL"]
    try:
        parsed = urlsplit(return_url)
    except ValueError:
        raise VerificationError("VNP_RETURN_URL is malformed") from None
    if (parsed.scheme not in {"http", "https"} or not parsed.hostname
            or parsed.username is not None or parsed.fragment
            or any(char.isspace() for char in return_url)):
        raise VerificationError("VNP_RETURN_URL must be an absolute HTTP(S) URL without credentials or a fragment")
    return Config(values["VNP_TMN_CODE"], values["VNP_HASH_SECRET"].encode(), payment_url, return_url, query_url)


def signature(secret: bytes, content: str) -> str:
    return hmac.new(secret, content.encode("utf-8"), hashlib.sha512).hexdigest()


def check_signature(secret: bytes, content: str, supplied: str) -> None:
    if not re.fullmatch(r"[0-9a-fA-F]{128}", supplied):
        raise VerificationError("Missing or malformed VNPAY signature")
    if not hmac.compare_digest(signature(secret, content), supplied.lower()):
        raise VerificationError("VNPAY signature mismatch")


def canonical_query(fields: dict[str, str]) -> str:
    # Match PHP urlencode in the VNPAY example, including escaped tildes.
    pairs = ((key, value) for key, value in sorted(fields.items()) if key not in SIGNATURE_FIELDS)
    return urlencode(list(pairs)).replace("~", "%7E")


def pipe_data(fields: dict, order: tuple[str, ...]) -> str:
    parts = []
    for key in order:
        value = fields.get(key)
        if value is None:
            parts.append("")
        elif type(value) in {str, int}:
            parts.append(str(value))
        else:
            raise VerificationError("Unexpected type in signed QueryDr response")
    return "|".join(parts)


def checkout(config: Config, ref: str, amount: int, now: datetime, ip: str) -> str:
    fields = {
        "vnp_Version": "2.1.0", "vnp_Command": "pay", "vnp_TmnCode": config.merchant,
        "vnp_Amount": str(amount * 100), "vnp_CurrCode": "VND", "vnp_TxnRef": ref,
        "vnp_OrderInfo": "Medi-Cine Sandbox " + ref, "vnp_OrderType": "other",
        "vnp_Locale": "vn", "vnp_ReturnUrl": config.return_url, "vnp_IpAddr": ip,
        "vnp_CreateDate": now.strftime(DATE_FORMAT),
        "vnp_ExpireDate": (now + timedelta(minutes=15)).strftime(DATE_FORMAT),
    }
    query = canonical_query(fields)
    return config.payment_url + "?" + query + "&vnp_SecureHash=" + signature(config.secret, query)


def unique_fields(pairs) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise VerificationError("Duplicate field in VNPAY payload")
        result[key] = value
    return result


def transaction_matches(config: Config, fields: dict, ref: str, amount: int) -> None:
    if fields.get("vnp_TmnCode") != config.merchant:
        raise VerificationError("Merchant mismatch")
    if fields.get("vnp_TxnRef") != ref:
        raise VerificationError("Transaction reference mismatch")
    if str(fields.get("vnp_Amount")) != str(amount * 100):
        raise VerificationError("Transaction amount mismatch")


def verify_ipn(config: Config, query: str, ref: str, amount: int) -> dict:
    fields = unique_fields(parse_qsl(query, keep_blank_values=True, strict_parsing=True, max_num_fields=64))
    signed = {key: value for key, value in fields.items() if key.startswith("vnp_")}
    canonical = canonical_query(signed)
    check_signature(config.secret, canonical, signed.get("vnp_SecureHash", ""))
    transaction_matches(config, signed, ref, amount)
    return {
        "response_code": status_code(signed, "vnp_ResponseCode"),
        "transaction_status": status_code(signed, "vnp_TransactionStatus"),
        "provider_transaction_no": transaction_number(signed),
        "fingerprint": hashlib.sha256(canonical.encode()).hexdigest(),
    }


def verify_browser_return(config: Config, url: str, ref: str, amount: int) -> dict:
    actual = urlsplit(url)
    if actual.scheme not in {"http", "https"} or not actual.netloc:
        raise VerificationError("Input must be the full browser return URL, including http:// or https://")
    expected = urlsplit(config.return_url)
    if (actual.scheme, actual.netloc, actual.path) != (expected.scheme, expected.netloc, expected.path):
        raise VerificationError("Browser URL does not match VNP_RETURN_URL")
    evidence = verify_ipn(config, actual.query, ref, amount)
    return {"source": "browser_return", "signature_verified": True, **evidence}


def query_request(config: Config, ref: str, created: str, now: datetime, ip: str,
                  provider_number: str | None = None) -> dict:
    request = dict(zip(QUERY_REQUEST_FIELDS, (
        secrets.token_hex(16), "2.1.0", "querydr", config.merchant, ref,
        created, now.strftime(DATE_FORMAT), ip, "Medi-Cine Sandbox query " + ref,
    )))
    if provider_number is not None:
        request["vnp_TransactionNo"] = transaction_number({"vnp_TransactionNo": provider_number})
    request["vnp_SecureHash"] = signature(config.secret, pipe_data(request, QUERY_REQUEST_FIELDS))
    return request


def status_code(fields: dict, name: str) -> str:
    code = fields.get(name)
    if not isinstance(code, str) or not re.fullmatch(r"[0-9]{2}", code):
        raise VerificationError(f"Missing or malformed {name}")
    return code


def transaction_number(fields: dict) -> str:
    number = str(fields.get("vnp_TransactionNo"))
    if not re.fullmatch(r"[0-9]{1,15}", number):
        raise VerificationError("Missing or malformed VNPAY transaction number")
    return number


def verify_query_response(config: Config, fields: dict, ref: str, amount: int) -> dict:
    supplied = fields.get("vnp_SecureHash")
    if supplied is None or supplied == "":
        reported = fields.get("vnp_ResponseCode")
        if isinstance(reported, str) and re.fullmatch(r"[0-9]{2}", reported):
            raise VerificationError(f"QueryDr reported unsigned response code {reported}")
    check_signature(config.secret, pipe_data(fields, QUERY_RESPONSE_FIELDS),
                    supplied if isinstance(supplied, str) else "")
    if fields.get("vnp_Command") != "querydr":
        raise VerificationError("QueryDr response command mismatch")
    response_code = status_code(fields, "vnp_ResponseCode")
    if response_code != "00":
        raise VerificationError(f"QueryDr returned signed response code {response_code}")
    transaction_matches(config, fields, ref, amount)
    if fields.get("vnp_TransactionType") != "01":
        raise VerificationError("QueryDr response is not a payment transaction")
    return {
        "response_code": response_code,
        "transaction_status": status_code(fields, "vnp_TransactionStatus"),
        "provider_transaction_no": transaction_number(fields),
    }


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def send_query(config: Config, payload: dict) -> dict:
    request = Request(config.query_url, data=json.dumps(payload).encode(),
                      headers={"Content-Type": "application/json", "Accept": "application/json"})
    try:
        with build_opener(NoRedirect()).open(request, timeout=15) as response:
            fields = json.loads(response.read(65537), object_pairs_hook=unique_fields)
    except HTTPError as error:
        raise VerificationError(f"QueryDr HTTP status {error.code}") from None
    except (URLError, TimeoutError):
        raise VerificationError("QueryDr endpoint is unreachable from this environment") from None
    except (json.JSONDecodeError, UnicodeError):
        raise VerificationError("QueryDr returned invalid JSON") from None
    if not isinstance(fields, dict):
        raise VerificationError("QueryDr returned an unexpected JSON structure")
    return fields


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=Path(".env"))
    commands = parser.add_subparsers(dest="command", required=True)
    generate = commands.add_parser("checkout", help="Generate a signed Sandbox checkout URL")
    generate.add_argument("--ref", default=None)
    for command, help_text in (
        ("verify-ipn", "Validate a captured provider IPN query string"),
        ("verify-return", "Inspect a signed browser return URL from stdin"),
        ("querydr", "Query and validate the transaction at VNPAY Sandbox"),
    ):
        commands.add_parser(command, help=help_text).add_argument("--ref", required=True)
    ipn, querydr = (commands.choices[name] for name in ("verify-ipn", "querydr"))
    browser_return = commands.choices["verify-return"]
    ipn.add_argument("--input", type=Path, required=True, help="File containing the raw IPN query string")
    querydr.add_argument("--created", required=True, help="Original checkout vnp_CreateDate at GMT+7")
    querydr.add_argument("--ipn-input", type=Path, help="Optionally compare QueryDr to a captured IPN")
    querydr.add_argument("--transaction-no", help="VNPAY vnp_TransactionNo for this checkout")
    for command in (generate, ipn, browser_return, querydr):
        command.add_argument("--amount", type=int, required=True, help="Integer VND")
    for command in (generate, querydr):
        command.add_argument("--ip", default="127.0.0.1", help="Client IP address")
    args = parser.parse_args()

    try:
        config = load_config(args.env_file)
        ref = args.ref or "BE02" + secrets.token_hex(12)
        if not re.fullmatch(r"[A-Za-z0-9]{1,100}", ref):
            raise VerificationError("The transaction reference must contain 1–100 alphanumeric characters")
        if not 5000 <= args.amount <= 9_999_999_999:
            raise VerificationError("Amount must be at least 5000 VND and fit the VNPAY amount field")
        now = datetime.now(VN_TIME)
        if args.command in {"checkout", "querydr"}:
            ipaddress.ip_address(args.ip)
        if args.command == "checkout":
            url = checkout(config, ref, args.amount, now, args.ip)
            evidence = {"ref": ref, "created": now.strftime(DATE_FORMAT), "amount_vnd": args.amount,
                        "checkout_url": url}
        elif args.command == "verify-ipn":
            query = args.input.read_text(encoding="utf-8-sig").strip().removeprefix("?")
            evidence = verify_ipn(config, query, ref, args.amount)
        elif args.command == "verify-return":
            evidence = verify_browser_return(config, sys.stdin.read().strip(), ref, args.amount)
        else:
            if not re.fullmatch(r"[0-9]{14}", args.created):
                raise VerificationError("Checkout creation time must have format yyyyMMddHHmmss")
            datetime.strptime(args.created, DATE_FORMAT)
            provider_number = args.transaction_no
            callback = None
            if args.ipn_input:
                query = args.ipn_input.read_text(encoding="utf-8-sig").strip().removeprefix("?")
                callback = verify_ipn(config, query, ref, args.amount)
                if provider_number and provider_number != callback["provider_transaction_no"]:
                    raise VerificationError("IPN and --transaction-no disagree")
                provider_number = callback["provider_transaction_no"]
            payload = query_request(config, ref, args.created, now, args.ip, provider_number)
            fields = send_query(config, payload)
            evidence = verify_query_response(config, fields, ref, args.amount)
            if provider_number and evidence["provider_transaction_no"] != provider_number:
                raise VerificationError("QueryDr returned a different VNPAY transaction number")
            if callback is not None:
                if callback["transaction_status"] != evidence["transaction_status"]:
                    raise VerificationError("QueryDr and IPN disagree on transaction status")
                evidence["ipn_matches"] = True
        print(json.dumps(evidence))
    except VerificationError as error:
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, ValueError):
        print("Could not read the input or validate its format", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
