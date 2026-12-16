"""Recover committed guidance events after a publisher outage. See README.md."""
import argparse
import json
from datetime import datetime, timezone


def instant(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Include a timezone in each timestamp")
    return parsed


def redrive(db, table, start, end, invoke=None):
    if end <= start:
        raise ValueError("End must be later than start")
    count = 0
    pages = db.get_paginator("scan").paginate(
        TableName=table, ConsistentRead=True,
        ProjectionExpression="facts, expiresAt",
        FilterExpression="attribute_exists(facts)",
    )
    for page in pages:
        for item in page["Items"]:
            expiry = item.get("expiresAt")
            if expiry and int(expiry["N"]) <= datetime.now(timezone.utc).timestamp():
                continue
            occurred = instant(json.loads(item["facts"]["S"])["occurredAt"])
            if not start <= occurred < end:
                continue
            if invoke:
                record = {"eventName": "INSERT", "dynamodb": {"NewImage": {"facts": item["facts"]}}}
                response = invoke(Payload=json.dumps({"Records": [record]}).encode())
                if response.get("FunctionError") or response["StatusCode"] != 200:
                    raise RuntimeError("Publisher failed. Fix delivery and retry the same interval.")
            count += 1
    return count


if __name__ == "__main__":
    import boto3
    from functools import partial

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stack")
    parser.add_argument("start", type=instant)
    parser.add_argument("end", type=instant)
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    stack = boto3.client("cloudformation").describe_stacks(StackName=args.stack)["Stacks"][0]
    outputs = {o["OutputKey"]: o["OutputValue"] for o in stack["Outputs"]}
    publish = None
    if args.publish:
        publish = partial(boto3.client("lambda").invoke, FunctionName=outputs["GuidancePublisherName"])
    result = redrive(boto3.client("dynamodb"), outputs["GuidanceCoreTableName"],
                     args.start, args.end, publish)
    print("Published" if publish else "Would publish", result, "receipts")
