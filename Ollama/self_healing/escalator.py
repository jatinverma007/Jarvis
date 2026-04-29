def build_escalation_payload(context: dict, fix: dict | None, retries: int) -> dict:
    fix = fix or {}
    suggested = fix.get("shell_command") or "Check logs and retry."
    return {
        "title": "System encountered an error",
        "what_happened": context.get("error_message", "Unknown error"),
        "diagnosis": fix.get("diagnosis", "Automatic diagnosis unavailable"),
        "suggested_fix": suggested,
        "retries": retries,
        "operation": context.get("operation", "unknown"),
    }
