import json
import os
import re
import time
import urllib.request

from .diagnostics import build_error_context
from .escalator import build_escalation_payload
from .fix_applier import apply_fix


class HealingEscalation(Exception):
    def __init__(self, payload: dict):
        super().__init__(payload.get("what_happened", "Self-healing escalation"))
        self.payload = payload


class SelfHealingEngine:
    def __init__(self, root_dir: str, max_retries: int = 3, retry_delay: float = 2.0):
        self.root_dir = root_dir
        self.max_retries = max_retries
        self.retry_delay = retry_delay
        self.logs_dir = os.path.join(root_dir, "logs")
        self.error_log_path = os.path.join(self.logs_dir, "errors.json")
        os.makedirs(self.logs_dir, exist_ok=True)
        if not os.path.exists(self.error_log_path):
            with open(self.error_log_path, "w", encoding="utf-8") as f:
                json.dump([], f)

    def _append_log(self, entry: dict):
        try:
            with open(self.error_log_path, "r", encoding="utf-8") as f:
                items = json.load(f)
            if not isinstance(items, list):
                items = []
        except Exception:
            items = []
        items.append(entry)
        items = items[-250:]
        with open(self.error_log_path, "w", encoding="utf-8") as f:
            json.dump(items, f, ensure_ascii=True, indent=2)

    def get_logs(self) -> list[dict]:
        try:
            with open(self.error_log_path, "r", encoding="utf-8") as f:
                items = json.load(f)
            return items if isinstance(items, list) else []
        except Exception:
            return []

    def clear_logs(self):
        with open(self.error_log_path, "w", encoding="utf-8") as f:
            json.dump([], f)

    def run_with_recovery(self, operation_name: str, fn, extra_context: dict | None = None):
        last_fix = None
        for attempt in range(self.max_retries):
            try:
                return fn()
            except Exception as exc:
                context = build_error_context(exc, operation_name, extra=extra_context or {})
                fix = self._choose_fix(context)
                last_fix = fix
                applied, result_msg = apply_fix(fix, context)
                self._append_log({
                    "timestamp": context.get("timestamp"),
                    "error_type": context.get("error_type"),
                    "error_message": context.get("error_message"),
                    "diagnosis": fix.get("diagnosis", ""),
                    "fix_applied": fix.get("shell_command") or fix.get("fix_description") or fix.get("fix_type"),
                    "fix_result": "success" if applied else "failed",
                    "retries": attempt + 1,
                    "operation": operation_name,
                    "details": result_msg,
                    "status": "fixed_automatically" if applied else "failed",
                })
                if not applied or fix.get("fix_type") == "escalate":
                    if attempt >= self.max_retries - 1:
                        raise HealingEscalation(build_escalation_payload(context, fix, attempt + 1))
                time.sleep(self.retry_delay)

        final_context = {"operation": operation_name, "error_message": "Unknown repeated failure"}
        raise HealingEscalation(build_escalation_payload(final_context, last_fix, self.max_retries))

    def _choose_fix(self, context: dict) -> dict:
        quick_fix = self._rule_based_fix(context)
        if quick_fix:
            return quick_fix
        ollama_fix = self._ollama_diagnose(context)
        if ollama_fix:
            confidence_value = ollama_fix.get("confidence")
            confidence = str(confidence_value or "").lower()
            if confidence == "low":
                ollama_fix["fix_type"] = "escalate"
            return ollama_fix
        return {
            "diagnosis": "Could not determine safe automatic fix.",
            "fix_type": "escalate",
            "fix_description": "Escalate to user for manual action.",
            "confidence": "low",
        }

    def _rule_based_fix(self, context: dict) -> dict | None:
        msg = (context.get("error_message") or "").lower()
        if "connection refused" in msg and "11434" in msg:
            return {
                "diagnosis": "Ollama service appears offline.",
                "fix_type": "config_change",
                "fix_description": "Start Ollama service and retry.",
                "shell_command": "nohup ollama serve >/tmp/ollama-self-heal.log 2>&1 &",
                "confidence": "high",
                "retry_after_fix": True,
            }
        if "model" in msg and "not found" in msg:
            return {
                "diagnosis": "Requested model is not downloaded.",
                "fix_type": "retry",
                "fix_description": "Retry with fallback model selection.",
                "confidence": "medium",
                "retry_after_fix": True,
            }
        mod = re.search(r"no module named ['\"]?([a-z0-9_.-]+)", msg)
        if mod:
            pkg = mod.group(1)
            return {
                "diagnosis": "Missing Python dependency.",
                "fix_type": "dependency_install",
                "fix_description": f"Install missing package {pkg}.",
                "shell_command": f"python3 -m pip install {pkg} --break-system-packages",
                "confidence": "high",
                "retry_after_fix": True,
            }
        if "permission denied" in msg:
            file_match = re.search(r"permission denied: ['\"]?([^'\"]+)", context.get("error_message") or "", re.IGNORECASE)
            if file_match:
                target = file_match.group(1)
                return {
                    "diagnosis": "File permission issue.",
                    "fix_type": "config_change",
                    "fix_description": f"Grant read access to {target}.",
                    "shell_command": f"chmod +r {target}",
                    "confidence": "medium",
                    "retry_after_fix": True,
                }
        if "json" in msg and "decode" in msg:
            return {
                "diagnosis": "Malformed JSON response likely transient.",
                "fix_type": "retry",
                "fix_description": "Retry operation with stricter JSON handling.",
                "confidence": "medium",
                "retry_after_fix": True,
            }
        return None

    def _pick_model(self) -> str:
        preferred = ["codellama", "llama3.1:8b", "llama3.2"]
        try:
            req = urllib.request.Request(
                "http://localhost:11434/api/tags",
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=4) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            available = [m.get("name", "") for m in payload.get("models", []) if isinstance(m, dict)]
            for p in preferred:
                if any(name.startswith(p) for name in available):
                    return next(name for name in available if name.startswith(p))
        except Exception:
            pass
        return "llama3.2"

    def _ollama_diagnose(self, context: dict) -> dict | None:
        system_prompt = """
You are an expert Python/JavaScript debugger and self-healing agent.
Return ONLY valid JSON object (no markdown) with keys:
diagnosis, fix_type, fix_description, code_fix, shell_command, confidence, retry_after_fix.
fix_type must be one of: code_change, config_change, dependency_install, retry, escalate.
Use minimal safe fixes only.
"""
        payload = {
            "model": self._pick_model(),
            "stream": False,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(context)},
            ],
        }
        try:
            req = urllib.request.Request(
                "http://localhost:11434/api/chat",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
            content = ((raw.get("message") or {}).get("content") or "").strip()
            if not content:
                return None
            if content.startswith("```"):
                content = content.strip("`")
                content = content.replace("json", "", 1).strip()
            result = json.loads(content)
            if not isinstance(result, dict):
                return None
            return result
        except Exception:
            return None
