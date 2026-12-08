"""Exercise the mock gateway and export/replay signed webhook JSON without logging secrets."""
import argparse
import hashlib
import hmac
import json
import os
from pathlib import Path
from urllib.parse import urlencode, quote
from urllib.request import Request, urlopen


def canonical(fields):
    return urlencode(sorted((k, str(v)) for k, v in fields.items() if k != "signature"),
                     safe="~", quote_via=quote).replace("%20", "+").replace("*", "%2A")


def sign(fields, secret):
    return {**fields, "signature": hmac.new(secret.encode(), canonical(fields).encode(), hashlib.sha256).hexdigest()}


def verify(fields, secret):
    supplied = fields.get("signature", "")
    return isinstance(supplied, str) and hmac.compare_digest(sign(fields, secret)["signature"], supplied.lower())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["scenario", "events", "replay", "verify-webhook", "replay-backend"])
    parser.add_argument("--ref")
    parser.add_argument("--account", default="medi-cine")
    parser.add_argument("--scenario", default="success", choices=["success", "fail", "duplicate", "late", "delay", "timeout", "conflict"])
    parser.add_argument("--delay-seconds", type=int, default=0)
    parser.add_argument("--input", type=Path)
    parser.add_argument("--backend-url", default="http://localhost:3000/api/v1/integrations/payments/gateway/webhook")
    args = parser.parse_args()
    secret = os.environ["MOCK_GATEWAY_WEBHOOK_SECRET"]
    if args.command in {"verify-webhook", "replay-backend"}:
        if not args.input:
            parser.error("--input is required")
        body = json.loads(args.input.read_text(encoding="utf-8"))
        if not verify(body, secret):
            parser.error("Invalid webhook signature")
        if args.command == "verify-webhook":
            print(json.dumps({"verified": True, "providerRef": body["providerRef"], "amount": body["amount"]}))
            return
        url = args.backend_url
    else:
        if not args.ref:
            parser.error("--ref is required")
        body = sign({"accountId": args.account, "providerRef": args.ref, "action": "scenario"}, secret)
        path = {"scenario": "webhook/payment", "events": "events", "replay": "replay"}[args.command]
        url = os.environ["MOCK_GATEWAY_BASE_URL"].rstrip("/") + "/" + path
        if args.command == "scenario":
            url += "?" + urlencode({"scenario": args.scenario, "delaySeconds": args.delay_seconds})
    request = Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}, method="POST")
    with urlopen(request, timeout=20) as response:
        print(response.read().decode())


if __name__ == "__main__":
    main()
