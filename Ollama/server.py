#!/usr/bin/env python3
import json
import os
import subprocess
import shlex
import shutil
import re
import traceback
import urllib.request
from datetime import datetime, timedelta
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
from urllib.error import HTTPError

from self_healing.healer import SelfHealingEngine, HealingEscalation


HOST = "0.0.0.0"
PORT = 8000
ROOT = os.path.dirname(os.path.abspath(__file__))
HEALER = SelfHealingEngine(ROOT)


def escape_applescript(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


def run_osascript(script: str) -> str:
    result = subprocess.run(["osascript", "-e", script], check=True, capture_output=True, text=True)
    return result.stdout.strip()


def run_shell(command: str) -> str:
    result = subprocess.run(command, shell=True, check=True, capture_output=True, text=True)
    return result.stdout.strip()


def fetch_ollama_models() -> list[dict]:
    req = urllib.request.Request(
        "http://localhost:11434/api/tags",
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=8) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    models = payload.get("models") or []
    return [m for m in models if isinstance(m, dict) and m.get("name")]


def newest_ollama_model_name(models: list[dict]) -> str | None:
    if not models:
        return None
    sorted_models = sorted(
        models,
        key=lambda m: (m.get("modified_at") or "", m.get("name") or ""),
        reverse=True,
    )
    return sorted_models[0].get("name")


def list_installed_apps() -> list[str]:
    apps = []
    roots = ["/Applications", "/System/Applications", os.path.expanduser("~/Applications")]
    for root in roots:
        if not os.path.isdir(root):
            continue
        try:
            for item in os.listdir(root):
                if item.endswith(".app"):
                    apps.append(item[:-4])
        except Exception:
            continue
    return sorted(set(apps))


def resolve_app_name(query: str) -> str:
    wanted = query.strip()
    if not wanted:
        raise ValueError("App name is empty")

    aliases = {
        "vscode": "Visual Studio Code",
        "vs code": "Visual Studio Code",
        "visual studio code": "Visual Studio Code",
    }
    normalized = wanted.lower()
    if normalized in aliases:
        return aliases[normalized]

    apps = list_installed_apps()
    if not apps:
        return wanted

    exact = next((a for a in apps if a.lower() == normalized), None)
    if exact:
        return exact

    contains = [a for a in apps if normalized in a.lower()]
    if len(contains) == 1:
        return contains[0]
    if len(contains) > 1:
        contains.sort(key=lambda x: len(x))
        return contains[0]

    words = [w for w in normalized.split() if w]
    if words:
        partial = [a for a in apps if all(w in a.lower() for w in words)]
        if partial:
            partial.sort(key=lambda x: len(x))
            return partial[0]

    return wanted


def resolve_contact(query: str) -> dict | None:
    wanted = query.strip().lower()
    if not wanted:
        return None

    script = '''
tell application "Contacts"
  set outText to ""
  repeat with p in people
    set pName to name of p
    set pPhone to ""
    set pEmail to ""
    try
      set pPhone to value of first phone of p
    end try
    try
      set pEmail to value of first email of p
    end try
    set outText to outText & pName & "||" & pPhone & "||" & pEmail & linefeed
  end repeat
end tell
return outText
'''
    rows = [r for r in run_osascript(script).splitlines() if r.strip()]
    contacts = []
    for row in rows:
        parts = row.split("||")
        if len(parts) < 3:
            continue
        contacts.append({
            "name": parts[0].strip(),
            "phone": parts[1].strip(),
            "email": parts[2].strip(),
        })
    if not contacts:
        return None

    exact = next((c for c in contacts if c["name"].lower() == wanted), None)
    if exact:
        return exact

    contains = [c for c in contacts if wanted in c["name"].lower()]
    if contains:
        contains.sort(key=lambda c: len(c["name"]))
        return contains[0]
    return None


def looks_like_phone(value: str) -> bool:
    cleaned = re.sub(r"[^0-9+]", "", value or "")
    return len(cleaned) >= 7


def looks_like_email(value: str) -> bool:
    return bool(value and "@" in value and "." in value.split("@")[-1])


def search_files(
    query: str,
    roots: list[str] | None = None,
    limit: int = 30,
    extension: str | None = None,
    max_age_days: int | None = None,
    min_size_kb: int | None = None,
    max_size_kb: int | None = None,
) -> list[dict]:
    needle = query.strip().lower()
    if not needle:
        raise ValueError("Search query is required")

    selected_roots = roots or [os.path.expanduser("~/Downloads"), os.path.expanduser("~/Documents")]
    now_ts = datetime.now().timestamp()
    normalized_ext = (extension or "").strip().lower().lstrip(".")
    results = []
    for root in selected_roots:
        expanded = os.path.expanduser(root)
        if not os.path.isdir(expanded):
            continue
        for base, _, files in os.walk(expanded):
            for file_name in files:
                lower_name = file_name.lower()
                if needle in lower_name:
                    if normalized_ext and not lower_name.endswith(f".{normalized_ext}"):
                        continue
                    full_path = os.path.join(base, file_name)
                    try:
                        stat = os.stat(full_path)
                        size_kb = max(1, int(stat.st_size / 1024))
                        if max_age_days is not None and (now_ts - stat.st_mtime) > max_age_days * 86400:
                            continue
                        if min_size_kb is not None and size_kb < min_size_kb:
                            continue
                        if max_size_kb is not None and size_kb > max_size_kb:
                            continue
                        results.append({
                            "name": file_name,
                            "path": full_path,
                            "modifiedAt": int(stat.st_mtime),
                            "sizeKb": size_kb,
                        })
                    except Exception:
                        continue
                    if len(results) >= limit * 3:
                        break
            if len(results) >= limit * 3:
                break
        if len(results) >= limit * 3:
            break

    results.sort(key=lambda item: item["modifiedAt"], reverse=True)
    return results[:limit]


def read_text_file(path: str, max_chars: int = 120_000) -> str:
    if not os.path.exists(path):
        raise ValueError("File does not exist")
    if os.path.isdir(path):
        raise ValueError("Path is a directory")
    # Try UTF-8 first, then fallback with replacement.
    try:
        with open(path, "r", encoding="utf-8") as f:
            return f.read(max_chars)
    except UnicodeDecodeError:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            return f.read(max_chars)


def search_file_contents(
    query: str,
    roots: list[str] | None = None,
    limit_files: int = 12,
    limit_hits: int = 30,
    extension: str | None = None,
) -> list[dict]:
    needle = query.strip().lower()
    if not needle:
        raise ValueError("query is required")
    normalized_ext = (extension or "").strip().lower().lstrip(".")
    selected_roots = roots or [os.path.expanduser("~/Downloads"), os.path.expanduser("~/Documents")]

    hits = []
    scanned_files = 0
    for root in selected_roots:
        expanded = os.path.expanduser(root)
        if not os.path.isdir(expanded):
            continue
        for base, _, files in os.walk(expanded):
            for file_name in files:
                if normalized_ext and not file_name.lower().endswith(f".{normalized_ext}"):
                    continue
                full_path = os.path.join(base, file_name)
                try:
                    with open(full_path, "r", encoding="utf-8", errors="ignore") as f:
                        line_no = 0
                        for line in f:
                            line_no += 1
                            if needle in line.lower():
                                snippet = line.strip()
                                hits.append({
                                    "name": file_name,
                                    "path": full_path,
                                    "line": line_no,
                                    "snippet": snippet[:240],
                                })
                                if len(hits) >= limit_hits:
                                    return hits
                    scanned_files += 1
                    if scanned_files >= limit_files:
                        return hits
                except Exception:
                    continue
    return hits


def create_macos_reminder(payload: dict) -> None:
    title = (payload.get("title") or "").strip()
    if not title:
        raise ValueError("Title is required")

    with_whom = (payload.get("withWhom") or "").strip()
    notes = (payload.get("notes") or "").strip()
    due_at = payload.get("dueAt")
    if due_at is None:
        raise ValueError("dueAt is required")

    due_dt = datetime.fromtimestamp(float(due_at) / 1000.0)
    lead_minutes = int(payload.get("leadMinutes") or 0)
    remind_dt = due_dt - timedelta(minutes=lead_minutes)
    due_str = due_dt.strftime("%m/%d/%Y %I:%M %p")
    remind_str = remind_dt.strftime("%m/%d/%Y %I:%M %p")
    list_name = (payload.get("listName") or "Reminders").strip() or "Reminders"

    body = notes
    if with_whom:
        body = f"With: {with_whom}" + (f" | Notes: {notes}" if notes else "")

    script = f'''
set reminderDate to date "{escape_applescript(due_str)}"
set remindDate to date "{escape_applescript(remind_str)}"
tell application "Reminders"
  set targetList to list "{escape_applescript(list_name)}"
  make new reminder at end of reminders of targetList with properties {{name:"{escape_applescript(title)}", body:"{escape_applescript(body)}", due date: reminderDate, remind me date: remindDate}}
end tell
'''
    run_osascript(script)


def list_macos_reminder_lists() -> list[str]:
    script = 'tell application "Reminders" to get name of every list'
    text = run_osascript(script)
    if not text:
        return ["Reminders"]
    names = [item.strip() for item in text.split(",") if item.strip()]
    return names or ["Reminders"]


def complete_macos_reminder(payload: dict) -> None:
    title = (payload.get("title") or "").strip()
    if not title:
        raise ValueError("Title is required")
    list_name = (payload.get("listName") or "Reminders").strip() or "Reminders"
    script = f'''
tell application "Reminders"
  set targetList to list "{escape_applescript(list_name)}"
  set targetReminder to first reminder of targetList whose name is "{escape_applescript(title)}" and completed is false
  set completed of targetReminder to true
end tell
'''
    run_osascript(script)


def list_upcoming_macos_reminders(limit: int = 12) -> list[dict]:
    script = f'''
set outputLines to ""
tell application "Reminders"
  repeat with l in lists
    set listName to name of l
    repeat with r in reminders of l
      if completed of r is false then
        set reminderName to name of r
        set reminderBody to body of r
        set dueValue to ""
        try
          set dueValue to (due date of r) as string
        end try
        set outputLines to outputLines & listName & "||" & reminderName & "||" & dueValue & "||" & reminderBody & linefeed
      end if
    end repeat
  end repeat
end tell
return outputLines
'''
    rows = [row for row in run_osascript(script).splitlines() if row.strip()]
    reminders = []
    for row in rows:
        parts = row.split("||")
        if len(parts) < 4:
            continue
        list_name, title, due_str, body = parts[0].strip(), parts[1].strip(), parts[2].strip(), parts[3].strip()
        reminders.append({
            "listName": list_name,
            "title": title,
            "dueAtText": due_str,
            "notes": body,
        })
    reminders.sort(key=lambda item: item["dueAtText"] or "zzzz")
    return reminders[:limit]


def handle_macos_command(payload: dict) -> dict:
    action = (payload.get("action") or "").strip()
    args = payload.get("args") or {}
    if not action:
        raise ValueError("action is required")

    if action == "calendar.today":
        script = '''
tell application "Calendar"
  set outputLines to ""
  repeat with c in calendars
    repeat with e in (every event of c whose start date ≥ (current date) and start date ≤ ((current date) + 1 * days))
      set outputLines to outputLines & (summary of e) & "||" & ((start date of e) as string) & linefeed
    end repeat
  end repeat
end tell
return outputLines
'''
        rows = [r for r in run_osascript(script).splitlines() if r.strip()]
        events = []
        for row in rows:
            parts = row.split("||")
            if len(parts) >= 2:
                events.append({"title": parts[0].strip(), "start": parts[1].strip()})
        return {"ok": True, "events": events}

    if action == "calendar.next":
        script = '''
tell application "Calendar"
  set nearestTitle to ""
  set nearestDate to missing value
  repeat with c in calendars
    repeat with e in (every event of c whose start date ≥ (current date))
      if nearestDate is missing value or (start date of e) < nearestDate then
        set nearestDate to (start date of e)
        set nearestTitle to (summary of e)
      end if
    end repeat
  end repeat
end tell
if nearestDate is missing value then
  return ""
end if
return nearestTitle & "||" & (nearestDate as string)
'''
        raw = run_osascript(script)
        if not raw:
            return {"ok": True, "event": None}
        title, start = raw.split("||", 1)
        return {"ok": True, "event": {"title": title.strip(), "start": start.strip()}}

    if action == "calendar.create":
        title = (args.get("title") or "").strip()
        start = (args.get("start") or "").strip()
        end = (args.get("end") or "").strip()
        calendar_name = (args.get("calendarName") or "Home").strip() or "Home"
        if not title or not start or not end:
            raise ValueError("calendar.create requires title, start, end")
        script = f'''
set startDate to date "{escape_applescript(start)}"
set endDate to date "{escape_applescript(end)}"
tell application "Calendar"
  tell calendar "{escape_applescript(calendar_name)}"
    make new event with properties {{summary:"{escape_applescript(title)}", start date:startDate, end date:endDate}}
  end tell
end tell
'''
        run_osascript(script)
        return {"ok": True, "message": "Event created."}

    if action == "notes.capture":
        text = (args.get("text") or "").strip()
        folder = (args.get("folder") or "Notes").strip() or "Notes"
        if not text:
            raise ValueError("notes.capture requires text")
        script = f'''
tell application "Notes"
  tell folder "{escape_applescript(folder)}"
    make new note with properties {{name:"Jarvis Quick Note", body:"{escape_applescript(text)}"}}
  end tell
end tell
'''
        run_osascript(script)
        return {"ok": True, "message": "Note captured."}

    if action == "notes.search":
        query = (args.get("query") or "").strip().lower()
        if not query:
            raise ValueError("notes.search requires query")
        script = '''
tell application "Notes"
  set outText to ""
  repeat with f in folders
    repeat with n in notes of f
      set outText to outText & (name of n) & "||" & (body of n) & linefeed
    end repeat
  end repeat
end tell
return outText
'''
        rows = [r for r in run_osascript(script).splitlines() if r.strip()]
        hits = []
        for row in rows:
            parts = row.split("||")
            if len(parts) >= 2:
                title = parts[0].strip()
                body = parts[1].strip()
                hay = f"{title} {body}".lower()
                if query in hay:
                    hits.append({"title": title, "snippet": body[:180]})
        return {"ok": True, "results": hits[:10]}

    if action == "notes.append":
        note_title = (args.get("title") or "").strip()
        text = (args.get("text") or "").strip()
        if not note_title or not text:
            raise ValueError("notes.append requires title and text")
        script = f'''
tell application "Notes"
  set targetNote to first note whose name is "{escape_applescript(note_title)}"
  set body of targetNote to (body of targetNote) & "<br>{escape_applescript(text)}"
end tell
'''
        run_osascript(script)
        return {"ok": True, "message": "Note updated."}

    if action == "messages.send":
        to = (args.get("to") or "").strip()
        text = (args.get("text") or "").strip()
        if not to or not text:
            raise ValueError("messages.send requires to and text")
        contact_used = None
        if not looks_like_phone(to) and not looks_like_email(to):
            resolved = resolve_contact(to)
            if resolved and resolved.get("phone"):
                to = resolved["phone"]
                contact_used = resolved["name"]
        script = f'''
tell application "Messages"
  set targetService to 1st service whose service type = iMessage
  set targetBuddy to buddy "{escape_applescript(to)}" of targetService
  send "{escape_applescript(text)}" to targetBuddy
end tell
'''
        run_osascript(script)
        if contact_used:
            return {"ok": True, "message": f"Message sent to {contact_used}."}
        return {"ok": True, "message": "Message sent."}

    if action == "mail.unread":
        limit = int(args.get("limit") or 8)
        script = '''
tell application "Mail"
  set outText to ""
  repeat with m in (messages of inbox whose read status is false)
    set outText to outText & (subject of m) & "||" & (sender of m) & linefeed
  end repeat
end tell
return outText
'''
        rows = [r for r in run_osascript(script).splitlines() if r.strip()]
        out = []
        for row in rows[:limit]:
            parts = row.split("||")
            if len(parts) >= 2:
                out.append({"subject": parts[0].strip(), "from": parts[1].strip()})
        return {"ok": True, "emails": out}

    if action == "mail.compose":
        to = (args.get("to") or "").strip()
        subject = (args.get("subject") or "").strip()
        body = (args.get("body") or "").strip()
        if not to:
            raise ValueError("mail.compose requires to")
        if not looks_like_email(to):
            resolved = resolve_contact(to)
            if resolved and resolved.get("email"):
                to = resolved["email"]
        script = f'''
tell application "Mail"
  set newMessage to make new outgoing message with properties {{subject:"{escape_applescript(subject)}", content:"{escape_applescript(body)}", visible:true}}
  tell newMessage
    make new to recipient at end of to recipients with properties {{address:"{escape_applescript(to)}"}}
  end tell
end tell
'''
        run_osascript(script)
        return {"ok": True, "message": "Mail draft created in Mail.app."}

    if action == "mail.send":
        to = (args.get("to") or "").strip()
        subject = (args.get("subject") or "").strip()
        body = (args.get("body") or "").strip()
        if not to:
            raise ValueError("mail.send requires to")
        if not looks_like_email(to):
            resolved = resolve_contact(to)
            if resolved and resolved.get("email"):
                to = resolved["email"]
        script = f'''
tell application "Mail"
  set newMessage to make new outgoing message with properties {{subject:"{escape_applescript(subject)}", content:"{escape_applescript(body)}", visible:false}}
  tell newMessage
    make new to recipient at end of to recipients with properties {{address:"{escape_applescript(to)}"}}
    send
  end tell
end tell
'''
        run_osascript(script)
        return {"ok": True, "message": "Email sent."}

    if action == "contacts.resolve":
        query = (args.get("query") or "").strip()
        if not query:
            raise ValueError("contacts.resolve requires query")
        match = resolve_contact(query)
        return {"ok": True, "contact": match}

    if action == "contacts.search":
        query = (args.get("query") or "").strip().lower()
        if not query:
            raise ValueError("contacts.search requires query")
        script = '''
tell application "Contacts"
  set outText to ""
  repeat with p in people
    set pName to name of p
    set pPhone to ""
    set pEmail to ""
    try
      set pPhone to value of first phone of p
    end try
    try
      set pEmail to value of first email of p
    end try
    set outText to outText & pName & "||" & pPhone & "||" & pEmail & linefeed
  end repeat
end tell
return outText
'''
        rows = [r for r in run_osascript(script).splitlines() if r.strip()]
        matches = []
        for row in rows:
            parts = row.split("||")
            if len(parts) < 3:
                continue
            item = {"name": parts[0].strip(), "phone": parts[1].strip(), "email": parts[2].strip()}
            if query in item["name"].lower():
                matches.append(item)
        matches.sort(key=lambda item: len(item["name"]))
        return {"ok": True, "contacts": matches[:8]}

    if action == "system.battery":
        out = run_shell("pmset -g batt | sed -n '2p'")
        return {"ok": True, "battery": out}

    if action == "system.diagnose":
        checks = []

        try:
            run_osascript('return "ok"')
            checks.append({"name": "AppleScript runtime", "status": "ok", "detail": "osascript is working"})
        except Exception as exc:
            checks.append({"name": "AppleScript runtime", "status": "fail", "detail": str(exc)})

        for binary in ("blueutil", "brightness", "shortcuts", "open", "networksetup", "pmset"):
            path = shutil.which(binary)
            checks.append({
                "name": f"CLI: {binary}",
                "status": "ok" if path else "warn",
                "detail": path or "Not installed or not in PATH",
            })

        try:
            apps = list_installed_apps()
            checks.append({
                "name": "Installed apps index",
                "status": "ok",
                "detail": f"Indexed {len(apps)} apps from Applications folders",
            })
        except Exception as exc:
            checks.append({"name": "Installed apps index", "status": "fail", "detail": str(exc)})

        overall = "ok"
        if any(c["status"] == "fail" for c in checks):
            overall = "fail"
        elif any(c["status"] == "warn" for c in checks):
            overall = "warn"
        return {"ok": True, "overall": overall, "checks": checks}

    if action == "system.wifi":
        state = (args.get("state") or "").strip().lower()
        if state not in ("on", "off"):
            raise ValueError("system.wifi requires state=on|off")
        run_shell(f"networksetup -setairportpower en0 {state}")
        return {"ok": True, "message": f"Wi-Fi turned {state}."}

    if action == "system.bluetooth":
        state = (args.get("state") or "").strip().lower()
        if state not in ("on", "off"):
            raise ValueError("system.bluetooth requires state=on|off")
        run_shell(f"blueutil -p {'1' if state == 'on' else '0'}")
        return {"ok": True, "message": f"Bluetooth turned {state}."}

    if action == "system.volume":
        level = int(args.get("level"))
        if level < 0 or level > 100:
            raise ValueError("Volume must be 0-100")
        run_osascript(f"set volume output volume {level}")
        return {"ok": True, "message": f"Volume set to {level}%."}

    if action == "system.brightness":
        level = int(args.get("level"))
        if level < 0 or level > 100:
            raise ValueError("Brightness must be 0-100")
        run_shell(f"brightness {level / 100.0}")
        return {"ok": True, "message": f"Brightness set to {level}%."}

    if action == "system.dnd":
        state = (args.get("state") or "").strip().lower()
        if state not in ("on", "off"):
            raise ValueError("system.dnd requires state=on|off")
        run_shell(f"shortcuts run \"Set Focus\" --input-path /dev/null --output-path /dev/null || true")
        return {"ok": True, "message": f"DND command triggered ({state})."}

    if action == "clipboard.read":
        text = run_shell("pbpaste")
        return {"ok": True, "text": text}

    if action == "clipboard.write":
        text = args.get("text") or ""
        escaped = shlex.quote(str(text))
        run_shell(f"printf %s {escaped} | pbcopy")
        return {"ok": True, "message": "Clipboard updated."}

    if action == "finder.open":
        path = (args.get("path") or "").strip()
        if not path:
            raise ValueError("finder.open requires path")
        run_shell(f"open {shlex.quote(path)}")
        return {"ok": True, "message": f"Opened {path}"}

    if action == "file.mkdir":
        path = (args.get("path") or "").strip()
        if not path:
            raise ValueError("file.mkdir requires path")
        os.makedirs(os.path.expanduser(path), exist_ok=True)
        return {"ok": True, "message": f"Folder ready: {path}"}

    if action == "file.create":
        path = (args.get("path") or "").strip()
        if not path:
            raise ValueError("file.create requires path")
        full = os.path.expanduser(path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "a", encoding="utf-8"):
            pass
        return {"ok": True, "message": f"File ready: {path}"}

    if action == "file.move":
        src = os.path.expanduser((args.get("src") or "").strip())
        dest = os.path.expanduser((args.get("dest") or "").strip())
        if not src or not dest:
            raise ValueError("file.move requires src and dest")
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        os.rename(src, dest)
        return {"ok": True, "message": "File moved."}

    if action == "file.rename":
        path = os.path.expanduser((args.get("path") or "").strip())
        new_name = (args.get("newName") or "").strip()
        if not path or not new_name:
            raise ValueError("file.rename requires path and newName")
        folder = os.path.dirname(path)
        dest = os.path.join(folder, new_name)
        os.rename(path, dest)
        return {"ok": True, "message": f"Renamed to {new_name}"}

    if action == "file.search":
        query = (args.get("query") or "").strip()
        roots = args.get("roots")
        limit = int(args.get("limit") or 30)
        extension = (args.get("extension") or "").strip() or None
        max_age_days = args.get("maxAgeDays")
        min_size_kb = args.get("minSizeKb")
        max_size_kb = args.get("maxSizeKb")
        items = search_files(
            query,
            roots=roots if isinstance(roots, list) else None,
            limit=max(1, min(limit, 100)),
            extension=extension,
            max_age_days=int(max_age_days) if max_age_days is not None else None,
            min_size_kb=int(min_size_kb) if min_size_kb is not None else None,
            max_size_kb=int(max_size_kb) if max_size_kb is not None else None,
        )
        return {"ok": True, "items": items}

    if action == "file.open":
        path = os.path.expanduser((args.get("path") or "").strip())
        if not path:
            raise ValueError("file.open requires path")
        if not os.path.exists(path):
            raise ValueError("File does not exist")
        run_shell(f"open {shlex.quote(path)}")
        return {"ok": True, "message": f"Opened {path}"}

    if action == "file.reveal":
        path = os.path.expanduser((args.get("path") or "").strip())
        if not path:
            raise ValueError("file.reveal requires path")
        if not os.path.exists(path):
            raise ValueError("File does not exist")
        run_shell(f"open -R {shlex.quote(path)}")
        return {"ok": True, "message": "Revealed in Finder."}

    if action == "file.read_text":
        path = os.path.expanduser((args.get("path") or "").strip())
        if not path:
            raise ValueError("file.read_text requires path")
        text = read_text_file(path, max_chars=int(args.get("maxChars") or 120000))
        return {"ok": True, "path": path, "text": text}

    if action == "file.search_content":
        query = (args.get("query") or "").strip()
        roots = args.get("roots")
        extension = (args.get("extension") or "").strip() or None
        items = search_file_contents(
            query,
            roots=roots if isinstance(roots, list) else None,
            extension=extension,
            limit_files=int(args.get("limitFiles") or 12),
            limit_hits=int(args.get("limitHits") or 30),
        )
        return {"ok": True, "items": items}

    if action == "safari.open":
        url = (args.get("url") or "").strip()
        if not url:
            raise ValueError("safari.open requires url")
        run_shell(f"open {shlex.quote(url)}")
        return {"ok": True, "message": f"Opened {url}"}

    if action == "safari.current":
        script = '''
tell application "Safari"
  if (count of windows) = 0 then return ""
  set t to current tab of front window
  set theUrl to URL of t
  set theTitle to name of t
  set theText to do JavaScript "document.body ? document.body.innerText.slice(0, 3500) : ''" in t
  return theTitle & "||" & theUrl & "||" & theText
end tell
'''
        raw = run_osascript(script)
        if not raw:
            return {"ok": True, "tab": None}
        parts = raw.split("||")
        if len(parts) < 3:
            return {"ok": True, "tab": None}
        return {"ok": True, "tab": {"title": parts[0], "url": parts[1], "text": "||".join(parts[2:])}}

    if action == "shortcuts.run":
        name = (args.get("name") or "").strip()
        if not name:
            raise ValueError("shortcuts.run requires name")
        run_shell(f"shortcuts run {shlex.quote(name)}")
        return {"ok": True, "message": f"Shortcut executed: {name}"}

    if action == "apps.open":
        name = (args.get("name") or "").strip()
        if not name:
            raise ValueError("apps.open requires name")
        resolved = resolve_app_name(name)
        run_shell(f"open -a {shlex.quote(resolved)}")
        return {"ok": True, "message": f"Opened {resolved}"}

    if action == "apps.quit":
        name = (args.get("name") or "").strip()
        if not name:
            raise ValueError("apps.quit requires name")
        run_osascript(f'tell application "{escape_applescript(name)}" to quit')
        return {"ok": True, "message": f"Quit {name}"}

    if action == "apps.switch":
        name = (args.get("name") or "").strip()
        if not name:
            raise ValueError("apps.switch requires name")
        run_osascript(f'tell application "{escape_applescript(name)}" to activate')
        return {"ok": True, "message": f"Switched to {name}"}

    if action == "apps.focus":
        keep = args.get("keep") or []
        keep_csv = ",".join([f'"{escape_applescript(item)}"' for item in keep if item])
        script = f'''
set keepApps to {{{keep_csv}}}
tell application "System Events"
  set appNames to name of every application process whose background only is false
end tell
repeat with a in appNames
  set appName to contents of a
  if keepApps does not contain appName then
    try
      tell application appName to quit
    end try
  end if
end repeat
'''
        run_osascript(script)
        return {"ok": True, "message": "Focus mode applied."}

    if action == "notifications.alert":
        title = (args.get("title") or "Jarvis Alert").strip()
        body = (args.get("body") or "").strip()
        run_osascript(f'display notification "{escape_applescript(body)}" with title "{escape_applescript(title)}"')
        return {"ok": True, "message": "Notification sent."}

    if action == "notifications.unread":
        return {"ok": True, "message": "macOS does not expose a reliable unread notification API without extra permissions."}

    if action == "media.control":
        cmd = (args.get("cmd") or "").strip().lower()
        if cmd not in ("play", "pause", "next"):
            raise ValueError("media.control supports play|pause|next")
        if cmd == "next":
            script = '''
try
  tell application "Spotify" to next track
on error
  tell application "Music" to next track
end try
'''
        elif cmd == "play":
            script = '''
try
  tell application "Spotify" to play
on error
  tell application "Music" to play
end try
'''
        else:
            script = '''
try
  tell application "Spotify" to pause
on error
  tell application "Music" to pause
end try
'''
        run_osascript(script)
        return {"ok": True, "message": f"Media command executed: {cmd}"}

    if action == "ollama.models":
        models = fetch_ollama_models()
        latest = newest_ollama_model_name(models)
        return {"ok": True, "models": [m.get("name") for m in models], "latestModel": latest}

    if action == "ollama.update_models":
        models = fetch_ollama_models()
        names = [m.get("name") for m in models if m.get("name")]
        if not names:
            return {"ok": True, "updated": [], "latestModel": None, "message": "No local Ollama models found."}
        updated = []
        failed = []
        for name in names:
            try:
                run_shell(f"ollama pull {shlex.quote(name)}")
                updated.append(name)
            except Exception:
                failed.append(name)
        refreshed = fetch_ollama_models()
        latest = newest_ollama_model_name(refreshed)
        message = f"Updated {len(updated)} model(s)."
        if failed:
            message += f" Failed: {', '.join(failed[:4])}"
        return {"ok": True, "updated": updated, "failed": failed, "latestModel": latest, "message": message}

    raise ValueError(f"Unknown action: {action}")


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS, GET")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/errors":
            self._send_json(200, {"ok": True, "errors": HEALER.get_logs()})
            return
        if parsed.path == "/api/reminders/macos/lists":
            try:
                lists = HEALER.run_with_recovery("list_reminder_lists", list_macos_reminder_lists)
                self._send_json(200, {"ok": True, "lists": lists})
                return
            except HealingEscalation as esc:
                self._send_json(500, {"ok": False, "escalated": True, "card": esc.payload})
                return
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
                return
        if parsed.path == "/api/reminders/macos/upcoming":
            try:
                reminders = HEALER.run_with_recovery("list_upcoming_reminders", list_upcoming_macos_reminders)
                self._send_json(200, {"ok": True, "reminders": reminders})
                return
            except HealingEscalation as esc:
                self._send_json(500, {"ok": False, "escalated": True, "card": esc.payload})
                return
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
                return
        return super().do_GET()

    def do_POST(self):
        if self.path == "/api/errors/clear":
            HEALER.clear_logs()
            self._send_json(200, {"ok": True})
            return

        if self.path == "/api/ollama/chat":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                data = self.rfile.read(length).decode("utf-8")
                payload = json.loads(data or "{}")
                # Respect client request; chat UI typically uses stream=true.
                payload["stream"] = bool(payload.get("stream", True))

                req = urllib.request.Request(
                    "http://127.0.0.1:11434/api/chat",
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                resp = urllib.request.urlopen(req, timeout=60)

                self.send_response(200)
                self.send_header("Content-Type", resp.headers.get("Content-Type") or "text/plain")
                self.end_headers()

                # Stream line-by-line to avoid buffering delays.
                while True:
                    line = resp.readline()
                    if not line:
                        break
                    self.wfile.write(line)
                    try:
                        self.wfile.flush()
                    except Exception:
                        pass
                return
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
                return

        if self.path not in ("/api/reminders/macos", "/api/reminders/macos/complete", "/api/macos/command", "/api/ollama/chat"):
            self.send_error(404, "Not found")
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            data = self.rfile.read(length).decode("utf-8")
            payload = HEALER.run_with_recovery("parse_request_json", lambda: json.loads(data or "{}"))
            if self.path == "/api/reminders/macos":
                HEALER.run_with_recovery("create_macos_reminder", lambda: create_macos_reminder(payload))
                self._send_json(200, {"ok": True})
                return
            if self.path == "/api/reminders/macos/complete":
                HEALER.run_with_recovery("complete_macos_reminder", lambda: complete_macos_reminder(payload))
                self._send_json(200, {"ok": True})
                return
            result = HEALER.run_with_recovery(
                "handle_macos_command",
                lambda: handle_macos_command(payload),
                extra_context={"operation_payload": payload},
            )
            self._send_json(200, result)
        except HealingEscalation as esc:
            self._send_json(500, {"ok": False, "escalated": True, "card": esc.payload})
        except Exception as exc:
            self._send_json(500, {"ok": False, "error": str(exc)})

    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

if __name__ == "__main__":
    os.chdir(ROOT)
    current_port = PORT
    while True:
        try:
            print(f"Serving on http://{HOST}:{current_port}")
            httpd = HTTPServer((HOST, current_port), Handler)
            httpd.serve_forever()
            break
        except OSError as exc:
            if "Address already in use" in str(exc):
                context = {
                    "error_type": type(exc).__name__,
                    "error_message": str(exc),
                    "operation": "start_http_server",
                    "file": __file__,
                    "code_snippet": "",
                    "timestamp": datetime.now().isoformat(),
                }
                HEALER._append_log({
                    "timestamp": context["timestamp"],
                    "error_type": context["error_type"],
                    "error_message": context["error_message"],
                    "diagnosis": "Port already in use",
                    "fix_applied": "Increment port by 1",
                    "fix_result": "success",
                    "retries": 1,
                    "operation": "start_http_server",
                    "status": "fixed_automatically",
                })
                current_port += 1
                continue
            raise
