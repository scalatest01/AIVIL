"""SDK for AIVIL: ask before an agent acts, and obey the answer.

Proceed only when the verdict's status is exactly "APPROVED". No setting and no
failure produces "APPROVED" unless the server said so about this agent.
"""

import time
import warnings
from urllib.parse import quote

import requests
from urllib3.exceptions import NewConnectionError

__version__ = "2.1.0"
__all__ = ["AIVIL", "AIVILError", "AIVILAuthError", "AIVILPlanError", "AIVILTimeoutError"]

AIVIL_API = "https://api.aivildev.com"
_VERDICTS = ("APPROVED", "ESCALATE", "BLOCKED")
_FALLBACKS = {"escalate": "ESCALATE", "block": "BLOCKED", "blocked": "BLOCKED"}


class AIVILError(Exception):
    def __init__(self, message, code=None, status=None):
        super().__init__(message)
        self.code = code
        self.status = status
        self.reason = None


class AIVILAuthError(AIVILError):
    def __init__(self, message):
        super().__init__(message, "AUTH_ERROR", 401)


class AIVILPlanError(AIVILError):
    def __init__(self, message, upgrade_url=None):
        super().__init__(message, "PLAN_LIMIT", 403)
        self.upgrade_url = upgrade_url or "https://aivildev.com/pricing"


class AIVILTimeoutError(AIVILError):
    def __init__(self, message):
        super().__init__(message, "TIMEOUT", 408)


def _segment(value, name):
    """An id is one path segment: it must not be able to name a different route."""
    text = str(value) if isinstance(value, int) and not isinstance(value, bool) else value
    if not isinstance(text, str) or text in ("", ".", ".."):
        raise AIVILError(f"{name} is missing or is not a valid id", "INVALID_ID", 400)
    return quote(text, safe="")


def _never_sent(error):
    """True only if no connection was made, so the server cannot have acted."""
    if isinstance(error, requests.ConnectTimeout):
        return True
    reason = getattr(error.args[0], "reason", None) if error.args else None
    return isinstance(reason, NewConnectionError)


def _is_verdict_for(data, agent_id):
    verdict = data.get("verdict")
    if data.get("success") is not True or not isinstance(verdict, dict):
        return False
    status = verdict.get("status")
    if status not in _VERDICTS:
        return False
    if status != "APPROVED":
        return True
    flags = verdict.get("flags", [])
    return (verdict.get("agent_id") == str(agent_id)
            and isinstance(flags, list) and "NEEDS_SIGNOFF" not in flags)


class AIVIL:
    def __init__(self, api_key, api_url=AIVIL_API, timeout=8, fallback_behavior="escalate",
                 retries=2, debug=False):
        if not api_key:
            raise AIVILError("api_key is required. Sign up at aivildev.com/signup", "CONFIG_ERROR", 400)
        self.api_key = api_key
        self.api_url = api_url.rstrip("/")
        self.timeout = timeout
        self.fallback_behavior = fallback_behavior
        self.retries = retries
        self.debug = debug
        if self._fallback_status(fallback_behavior) is None:
            warnings.warn(f'[AIVIL] fallback "{fallback_behavior}" is not supported. Using "escalate".')

    @staticmethod
    def _fallback_status(value):
        return _FALLBACKS.get(value.lower()) if isinstance(value, str) else None

    def _log(self, message):
        if self.debug:
            print(f"[AIVIL] {message}")

    def _request(self, method, path, body=None, attempt=0):
        self._log(f"{method} {path} (attempt {attempt + 1})")
        try:
            response = requests.request(
                method, f"{self.api_url}{path}",
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {self.api_key}",
                         "User-Agent": f"aivil-python/{__version__}"},
                json=body, timeout=self.timeout)
        except (requests.exceptions.InvalidURL, requests.exceptions.MissingSchema,
                requests.exceptions.InvalidSchema, requests.exceptions.InvalidHeader,
                requests.exceptions.InvalidJSONError, UnicodeError):
            # A fault on this side is not an outage. The library's message may quote the key.
            raise AIVILError("Invalid SDK configuration or request", "CONFIG_ERROR", 400) from None
        except requests.RequestException as error:
            # A request that changes something is sent again only if it never left.
            if attempt < self.retries and (method == "GET" or _never_sent(error)):
                time.sleep(1)
                return self._request(method, path, body, attempt + 1)
            if isinstance(error, requests.Timeout):
                raise AIVILTimeoutError(f"Timed out after {self.timeout}s") from None
            raise AIVILError(f"Cannot connect to AIVIL ({type(error).__name__})", "CONNECTION_ERROR") from None

        status = response.status_code
        try:
            data = response.json()
        except ValueError:
            data = None
        message = data.get("error") if isinstance(data, dict) else None
        if status == 401:
            raise AIVILAuthError(message or "Invalid API key")
        if status == 403:
            if isinstance(data, dict) and data.get("code") == "AGENT_KEY_FORBIDDEN":
                raise AIVILError(message or "This needs an admin key", "AGENT_KEY_FORBIDDEN", 403)
            raise AIVILPlanError(message or "Plan limit", data.get("upgrade_url") if isinstance(data, dict) else None)
        if status >= 300:
            error = AIVILError(message or f"Error {status}", "API_ERROR", status)
            # Why, when the server says: "MISMATCH", "ALREADY_CLAIMED", ...
            error.reason = data.get("code") if isinstance(data, dict) else None
            raise error
        if not isinstance(data, dict):
            raise AIVILError(f"Server returned an unreadable answer (status {status})", "PARSE_ERROR", status)
        return data

    def create_agent(self, config):
        for field in ("name", "role", "owner", "jurisdiction"):
            if field not in config:
                raise AIVILError(f"create_agent requires '{field}'", "MISSING_FIELD", 400)
        return self._request("POST", "/agents", config)

    def audit(self, agent_id, action, fallback=None):
        """Check an action before doing it. Proceed only if status == "APPROVED"."""
        try:
            data = self._request("POST", f"/agents/{_segment(agent_id, 'agent_id')}/audit", {"action": action})
            if _is_verdict_for(data, agent_id):
                return data["verdict"]
            failure = AIVILError("The response held no valid verdict.", "BAD_RESPONSE", 502)
        except AIVILError as error:
            # The server, or the SDK itself, refused this request: that is not an outage.
            if error.status and 400 <= error.status < 500 and error.code != "TIMEOUT":
                raise
            failure = error
        chosen = fallback or self.fallback_behavior
        status = self._fallback_status(chosen) or "ESCALATE"
        warnings.warn(f"[AIVIL] No verdict ({failure}). Fallback: {status}")
        return {"status": status, "reason": f"AIVIL gave no verdict. Fallback: {status}",
                "flags": ["AIVIL_FALLBACK"], "agent_id": agent_id, "fallback": True}

    # Approvals. An ESCALATE verdict may carry approval_id. The account owner decides
    # in the dashboard; the SDK cannot. There is no fallback here: any failure raises.

    def _approval_path(self, agent_id, approval_id):
        return f"/agents/{_segment(agent_id, 'agent_id')}/approvals/{_segment(approval_id, 'approval_id')}"

    def get_approval(self, agent_id, approval_id):
        """The request and its status: "pending", "approved", "rejected", ..."""
        data = self._request("GET", self._approval_path(agent_id, approval_id))
        approval = data.get("approval")
        if data.get("success") is not True or not isinstance(approval, dict) or approval.get("id") != approval_id:
            raise AIVILError("The response did not hold the request. Do not proceed.", "BAD_RESPONSE", 502)
        return approval

    def claim_approval(self, agent_id, approval_id, action):
        """Take an approved request, once, just before acting. Proceed only if this returns.

        Pass the same type, amount, domain and description you audited. If the answer
        is lost the approval may be used up: do not act.
        """
        sent = {k: action[k] for k in ("type", "amount", "domain", "description") if k in action}
        data = self._request("POST", self._approval_path(agent_id, approval_id) + "/claim", {"action": sent})
        if (data.get("success") is not True or data.get("claimed") is not True
                or data.get("approval_id") != approval_id):
            raise AIVILError("The response did not confirm the claim. Do not proceed.", "BAD_RESPONSE", 502)
        return data

    def report_execution(self, agent_id, approval_id, outcome, reference=None):
        """Say what happened: "executed" or "failed". AIVIL records it and does not verify it."""
        body = {"outcome": outcome}
        if reference is not None:
            body["reference"] = reference
        return self._request("POST", self._approval_path(agent_id, approval_id) + "/result", body)

    def list_agents(self):
        return self._request("GET", "/agents")["agents"]

    def get_agent(self, agent_id):
        return self._request("GET", f"/agents/{_segment(agent_id, 'agent_id')}")["agent"]

    def find_agent(self, name):
        return next((a for a in self.list_agents() if a["name"] == name), None)

    def get_or_create(self, config):
        existing = self.find_agent(config["name"])
        if existing:
            return {"agent": existing, "created": False}
        return {**self.create_agent(config), "created": True}

    def update_policy(self, agent_id, policy, reason="Policy update"):
        return self._request("PATCH", f"/agents/{_segment(agent_id, 'agent_id')}/policy",
                             {"policy": policy, "change_reason": reason})

    def suspend(self, agent_id, reason="Suspended by developer"):
        return self._request("POST", f"/agents/{_segment(agent_id, 'agent_id')}/suspend", {"reason": reason})

    def reactivate(self, agent_id, reason="Human review completed"):
        return self._request("POST", f"/agents/{_segment(agent_id, 'agent_id')}/reactivate", {"reason": reason})

    def retire(self, agent_id, reason="Retired by developer"):
        return self._request("POST", f"/agents/{_segment(agent_id, 'agent_id')}/retire", {"reason": reason})

    def get_audit_log(self, agent_id, limit=50):
        return self._request("GET", f"/agents/{_segment(agent_id, 'agent_id')}/audit?limit={int(limit)}")["logs"]

    def verify(self, agent_id):
        return self._request("GET", f"/verify/{_segment(agent_id, 'agent_id')}")

    def get_stats(self):
        return self._request("GET", "/stats")
