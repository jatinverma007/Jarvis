import os
import re
import shlex
import subprocess


def _run_shell(command: str) -> tuple[bool, str]:
    try:
        result = subprocess.run(command, shell=True, check=True, capture_output=True, text=True)
        return True, (result.stdout or "").strip()
    except Exception as exc:
        return False, str(exc)


def _apply_code_fix(payload: dict) -> tuple[bool, str]:
    target_file = (payload or {}).get("file") or ""
    find_text = (payload or {}).get("find") or ""
    replace_text = (payload or {}).get("replace") or ""
    if not target_file or not find_text:
        return False, "Invalid code_fix payload"
    if not os.path.isfile(target_file):
        return False, f"File not found: {target_file}"

    with open(target_file, "r", encoding="utf-8") as f:
        content = f.read()
    if find_text not in content:
        return False, "Target find text not found in file"
    updated = content.replace(find_text, replace_text, 1)
    with open(target_file, "w", encoding="utf-8") as f:
        f.write(updated)
    return True, f"Updated {target_file}"


def apply_fix(fix: dict, error_context: dict) -> tuple[bool, str]:
    fix_type = (fix or {}).get("fix_type", "escalate")
    if fix_type == "retry":
        return True, "Transient retry requested"
    if fix_type == "dependency_install":
        command = (fix or {}).get("shell_command") or ""
        if not command:
            message = (error_context.get("error_message") or "").lower()
            match = re.search(r"no module named ['\"]?([a-z0-9_.-]+)", message)
            if match:
                pkg = match.group(1)
                command = f"python3 -m pip install {shlex.quote(pkg)} --break-system-packages"
        if not command:
            return False, "No dependency install command provided"
        return _run_shell(command)
    if fix_type == "config_change":
        command = (fix or {}).get("shell_command") or ""
        if command:
            return _run_shell(command)
        return True, "Config change acknowledged"
    if fix_type == "code_change":
        return _apply_code_fix((fix or {}).get("code_fix") or {})
    if fix_type == "escalate":
        return False, "Escalation requested"
    return False, f"Unsupported fix_type: {fix_type}"
