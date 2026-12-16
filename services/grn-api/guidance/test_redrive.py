import json
import unittest
from unittest.mock import Mock

from redrive import instant, redrive


class Recovery(unittest.TestCase):
    def test_replay(self):
        start = "2026-12-01T00:00:00Z"
        end = "2026-12-02T00:00:00Z"
        facts = {"S": json.dumps({"occurredAt": start, "correlationId": "trace"})}
        db = Mock()
        db.get_paginator.return_value.paginate.return_value = [
            {"Items": [{"facts": facts, "expiresAt": {"N": "1"}},
                       {"facts": {"S": json.dumps({"occurredAt": end})}}]},
            {"Items": [{"facts": facts, "progress": {"S": "private"}}]},
        ]
        args = db, "core", instant(start), instant(end)
        self.assertEqual(redrive(*args), 1)
        invoke = Mock(return_value={"StatusCode": 200})
        self.assertEqual(redrive(*args, invoke), 1)
        invoke.assert_called_once()
        record, = json.loads(invoke.call_args.kwargs["Payload"])["Records"]
        self.assertEqual(record, {"eventName": "INSERT", "dynamodb": {"NewImage": {"facts": facts}}})
        invoke.return_value["FunctionError"] = "Unhandled"
        with self.assertRaises(RuntimeError):
            redrive(*args, invoke)
