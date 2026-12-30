"""No setting and no failure approves. Runs against a local server only."""
import itertools
import json
import os
import sys
import threading
import time
import unittest
import warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from aivil import AIVIL, AIVILAuthError, AIVILError, AIVILPlanError, __version__  # noqa: E402

GOOD = {"success": True, "verdict": {"status": "APPROVED", "agent_id": "AGT-1"}}
ACTION = {"type": "search"}


class Server(BaseHTTPRequestHandler):
    reply = (200, json.dumps(GOOD))
    delay = 0
    hits = []

    def do_POST(self):
        type(self).hits.append(self.path)
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        time.sleep(type(self).delay)
        status, body = type(self).reply
        try:
            self.send_response(status)
            self.end_headers()
            self.wfile.write(body.encode())
        except OSError:
            pass

    do_GET = do_POST

    def log_message(self, *args):
        pass


class Safety(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Server)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.httpd.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def setUp(self):
        Server.reply, Server.delay, Server.hits = (200, json.dumps(GOOD)), 0, []
        warnings.simplefilter("ignore")

    def sdk(self, **extra):
        return AIVIL("test-key", api_url=extra.pop("url", self.url), retries=extra.pop("retries", 0), **extra)

    def test_a_real_verdict_is_passed_on(self):
        for status in ("APPROVED", "ESCALATE", "BLOCKED"):
            Server.reply = (200, json.dumps({"success": True, "verdict": {"status": status, "agent_id": "AGT-1"}}))
            self.assertEqual(self.sdk().audit("AGT-1", ACTION)["status"], status)

    def test_nothing_else_approves(self):
        settings = ["approve", "APPROVE", "approved", "APPROVED", "allow", "block", "escalate", "", None, True, 1]
        wrong_agent = {"success": True, "verdict": {"status": "APPROVED", "agent_id": "AGT-2"}}
        signoff = {"success": True, "verdict": {"status": "APPROVED", "agent_id": "AGT-1", "flags": ["NEEDS_SIGNOFF"]}}
        answers = [(500, '{"error":"x"}'), (502, "<html>"), (200, "not json"), (200, "{}"), (200, "null"),
                   (200, "[]"), (200, json.dumps({**GOOD, "success": False})), (200, json.dumps(wrong_agent)),
                   (200, json.dumps(signoff)), (500, json.dumps(GOOD)), (302, json.dumps(GOOD))]
        for setting, answer in itertools.product(settings, answers):
            Server.reply = answer
            for verdict in (self.sdk(fallback_behavior=setting).audit("AGT-1", ACTION),
                            self.sdk().audit("AGT-1", ACTION, fallback=setting)):
                self.assertIn(verdict["status"], ("ESCALATE", "BLOCKED"), (setting, answer))
                self.assertIs(verdict["fallback"], True)
        for setting in settings:
            verdict = self.sdk(fallback_behavior=setting, url="http://127.0.0.1:1").audit("AGT-1", ACTION)
            self.assertNotEqual(verdict["status"], "APPROVED")

    def test_block_means_blocked(self):
        Server.reply = (500, "{}")
        self.assertEqual(self.sdk(fallback_behavior="block").audit("AGT-1", ACTION)["status"], "BLOCKED")

    def test_refusals_raise(self):
        for status, kind in ((401, AIVILAuthError), (403, AIVILPlanError), (400, AIVILError), (429, AIVILError)):
            Server.reply = (status, '{"error":"no"}')
            with self.assertRaises(kind):
                self.sdk().audit("AGT-1", ACTION)

    def test_a_timed_out_audit_is_not_sent_again(self):
        Server.delay = 0.6
        self.assertEqual(self.sdk(timeout=0.2, retries=2).audit("AGT-1", ACTION)["status"], "ESCALATE")
        time.sleep(0.6)
        self.assertEqual(len(Server.hits), 1)

    def test_an_id_cannot_change_the_route(self):
        with self.assertRaises(AIVILError):
            self.sdk().audit("..", ACTION)
        self.sdk().audit("a/b", ACTION)
        self.assertEqual(Server.hits, ["/agents/a%2Fb/audit"])

    def test_a_bad_key_is_not_an_outage_and_is_not_quoted(self):
        with self.assertRaises(AIVILError) as caught:
            AIVIL("secret\nkey", api_url=self.url, retries=0).audit("AGT-1", ACTION)
        self.assertNotIn("secret", str(caught.exception))

    def test_approvals_raise_unless_the_server_confirms(self):
        calls = (lambda: self.sdk().get_approval("AGT-1", "APR-1"),
                 lambda: self.sdk().claim_approval("AGT-1", "APR-1", ACTION))
        other = {"success": True, "claimed": True, "approval_id": "APR-2", "approval": {"id": "APR-2"}}
        for answer in ((200, "{}"), (200, "null"), (200, json.dumps(other)), (500, "{}"),
                       (409, '{"error":"no","code":"ALREADY_CLAIMED"}')):
            Server.reply = answer
            for call in calls:
                with self.assertRaises(AIVILError):
                    call()

    def test_approval_calls_and_refusal_reason(self):
        Server.reply = (200, json.dumps({"success": True, "claimed": True, "approval_id": "APR-1",
                                         "approval": {"id": "APR-1", "status": "approved"}}))
        self.assertEqual(self.sdk().get_approval("AGT-1", "APR-1")["status"], "approved")
        self.sdk().claim_approval("AGT-1", "APR-1", ACTION)
        self.sdk().report_execution("AGT-1", "APR-1", "executed")
        self.assertEqual(Server.hits, ["/agents/AGT-1/approvals/APR-1",
                                       "/agents/AGT-1/approvals/APR-1/claim",
                                       "/agents/AGT-1/approvals/APR-1/result"])
        Server.reply = (409, '{"error":"used","code":"ALREADY_CLAIMED"}')
        with self.assertRaises(AIVILError) as caught:
            self.sdk().claim_approval("AGT-1", "APR-1", ACTION)
        self.assertEqual(caught.exception.reason, "ALREADY_CLAIMED")

    def test_version(self):
        with open(os.path.join(os.path.dirname(__file__), "..", "pyproject.toml"), encoding="utf-8") as f:
            self.assertIn(f'version = "{__version__}"', f.read())


if __name__ == "__main__":
    unittest.main()
