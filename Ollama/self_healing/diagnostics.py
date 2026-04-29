import os
import traceback
from datetime import datetime


def extract_code_snippet(file_path: str, line_no: int | None, radius: int = 4) -> str:
    if not file_path or not os.path.isfile(file_path):
        return ""
    try:
        with open(file_path, "r", encoding="utf-8") as f:
            lines = f.readlines()
        if not line_no:
            return "".join(lines[: min(len(lines), 12)])
        start = max(0, line_no - radius - 1)
        end = min(len(lines), line_no + radius)
        return "".join(lines[start:end])
    except Exception:
        return ""


def build_error_context(exc: Exception, operation: str, extra: dict | None = None) -> dict:
    tb = traceback.extract_tb(exc.__traceback__)
    frame = tb[-1] if tb else None
    file_name = frame.filename if frame else ""
    line_no = frame.lineno if frame else None
    snippet = extract_code_snippet(file_name, line_no)
    context = {
        "error_type": type(exc).__name__,
        "error_message": str(exc),
        "stack_trace": traceback.format_exc(),
        "operation": operation,
        "file": file_name,
        "line": line_no,
        "code_snippet": snippet,
        "timestamp": datetime.now().isoformat(),
    }
    if extra:
        context.update(extra)
    return context
