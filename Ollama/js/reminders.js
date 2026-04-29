const STORAGE_KEY = 'jarvis_reminders_v1';

function detectReminderIntent(text) {
  const normalized = text.toLowerCase();
  return /(add|set|create).*(appointment|reminder|meeting)/.test(normalized)
    || /appointment for (today|tomorrow)/.test(normalized)
    || /remind me/.test(normalized);
}

function parseDateTime(input) {
  const now = new Date();
  const text = input.toLowerCase();
  const dayOffset = text.includes('tomorrow') ? 1 : 0;
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
  const timeMatch = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (!timeMatch) return null;

  let hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2] || '0');
  const meridiem = timeMatch[3]?.toLowerCase();
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;

  base.setHours(hour, minute, 0, 0);
  return base.getTime();
}

function isSkipIntent(text) {
  const normalized = text.trim().toLowerCase();
  return normalized === 'skip'
    || normalized === 'leave it'
    || normalized === 'leave this'
    || normalized === 'no idea'
    || normalized === 'whatever'
    || normalized === 'any';
}

function isCancelIntent(text) {
  const normalized = text.trim().toLowerCase();
  return normalized === 'cancel'
    || normalized === 'stop'
    || normalized === 'never mind'
    || normalized === 'nevermind'
    || normalized === 'abort';
}

function parseQuickReminder(text) {
  const normalized = text.trim();
  const match = normalized.match(/(?:remind me to|set reminder for|set a reminder for)\s+(.+?)\s+(?:at|on)\s+(.+)/i);
  if (!match) return null;
  const title = match[1].trim();
  const whenText = match[2].trim();
  const dueAt = parseDateTime(whenText);
  if (!title || !dueAt) return null;
  return { title, dueAt };
}

function formatReminderTime(timestamp) {
  return new Date(timestamp).toLocaleString([], {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function parseLeadMinutes(text) {
  const normalized = text.toLowerCase().trim();
  if (normalized === 'skip' || normalized === '0' || normalized === 'none') return 0;
  const match = normalized.match(/(\d{1,3})/);
  if (!match) return null;
  return Number(match[1]);
}

function parseDoneIntent(text) {
  const normalized = text.trim().toLowerCase();
  const markMatch = normalized.match(/^mark(?:\s+it)?\s+done\s+(.+)$/);
  if (markMatch) return markMatch[1].trim();
  const completeMatch = normalized.match(/^complete\s+(?:reminder\s+)?(.+)$/);
  if (completeMatch) return completeMatch[1].trim();
  return null;
}

function isShowRemindersIntent(text) {
  const normalized = text.trim().toLowerCase();
  return normalized === 'show my reminders'
    || normalized === 'show reminders'
    || normalized === 'show reminder'
    || normalized === 'list reminders'
    || normalized === 'list reminder'
    || normalized === 'my reminders'
    || normalized === 'my reminder'
    || /^show .*reminder/.test(normalized)
    || /^list .*reminder/.test(normalized);
}

export function createReminderController({ dom, addAssistantMessage, speak, showError }) {
  const state = {
    reminders: [],
    draft: null,
    macLists: ['Reminders'],
    lastSyncAt: 0
  };

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.reminders));
  }

  function render() {
    const active = state.reminders.filter((item) => !item.completed);
    dom.reminderCount.textContent = `${active.length} active`;
    dom.reminderList.innerHTML = '';
    if (active.length === 0) {
      dom.reminderList.innerHTML = '<div class="reminder-empty">No reminders yet.</div>';
      return;
    }

    active
      .sort((a, b) => a.dueAt - b.dueAt)
      .slice(0, 6)
      .forEach((reminder) => {
        const card = document.createElement('div');
        card.className = 'reminder-item';
        card.innerHTML = `
          <div class="reminder-title">${reminder.title}</div>
          <div class="reminder-meta">${formatReminderTime(reminder.dueAt)}${reminder.withWhom ? ` · with ${reminder.withWhom}` : ''} · list ${reminder.listName}</div>
        `;
        dom.reminderList.appendChild(card);
      });
  }

  function triggerReminder(reminder) {
    if (reminder.notified || reminder.completed) return;
    reminder.notified = true;
    save();
    render();

    const message = `Reminder: ${reminder.title}${reminder.withWhom ? ` with ${reminder.withWhom}` : ''}`;
    addAssistantMessage(message);
    speak(message);

    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification('JARVIS Reminder', { body: message });
    }
  }

  function schedule(reminder) {
    if (reminder.completed) return;
    const leadMs = (reminder.leadMinutes || 0) * 60 * 1000;
    const alertAt = reminder.dueAt - leadMs;
    const delay = alertAt - Date.now();
    if (delay <= 0) {
      triggerReminder(reminder);
      return;
    }
    window.setTimeout(() => triggerReminder(reminder), delay);
  }

  function ensureNotificationPermission() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') Notification.requestPermission();
  }

  async function finishDraft() {
    const reminder = {
      id: crypto.randomUUID(),
      title: state.draft.title,
      withWhom: state.draft.withWhom,
      notes: state.draft.notes,
      dueAt: state.draft.dueAt,
      listName: state.draft.listName,
      leadMinutes: state.draft.leadMinutes,
      notified: false,
      completed: false,
      syncedToMac: false
    };
    state.reminders.push(reminder);
    save();
    render();
    schedule(reminder);
    state.draft = null;

    addAssistantMessage(`Done. Reminder set for ${formatReminderTime(reminder.dueAt)} in ${reminder.listName}.`);
    reminder.syncedToMac = await syncToMacOS(reminder);
    save();
  }

  async function syncToMacOS(reminder) {
    try {
      const res = await fetch('/api/reminders/macos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: reminder.title,
          withWhom: reminder.withWhom,
          notes: reminder.notes,
          dueAt: reminder.dueAt,
          listName: reminder.listName,
          leadMinutes: reminder.leadMinutes
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      addAssistantMessage('Also added to macOS Reminders app.');
    } catch {
      addAssistantMessage('Could not add to macOS Reminders. Local reminder is still active.');
    }
  }

  async function completeOnMacOS(reminder) {
    try {
      await fetch('/api/reminders/macos/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: reminder.title,
          listName: reminder.listName
        })
      });
    } catch {
      // Local completion still succeeds even if macOS call fails.
    }
  }

  async function markDoneByText(text) {
    const requested = parseDoneIntent(text);
    if (!requested) return false;
    const target = state.reminders
      .filter((item) => !item.completed)
      .find((item) => item.title.toLowerCase().includes(requested));
    if (!target) {
      addAssistantMessage('I could not find an active reminder with that name.');
      return true;
    }
    target.completed = true;
    target.notified = true;
    save();
    render();
    await completeOnMacOS(target);
    addAssistantMessage(`Marked done: ${target.title}`);
    return true;
  }

  async function loadMacLists() {
    try {
      const res = await fetch('/api/reminders/macos/lists');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      if (Array.isArray(payload.lists) && payload.lists.length > 0) {
        state.macLists = payload.lists;
      }
    } catch {
      state.macLists = ['Reminders'];
    }
  }

  async function showMacReminders() {
    try {
      const res = await fetch('/api/reminders/macos/upcoming');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      const items = Array.isArray(payload.reminders) ? payload.reminders : [];
      if (items.length === 0) {
        addAssistantMessage('No pending reminders found in macOS Reminders.');
        return true;
      }
      const lines = items.slice(0, 8).map((item, idx) => (
        `${idx + 1}. ${item.title} [${item.listName}]${item.dueAtText ? ` at ${item.dueAtText}` : ''}`
      ));
      addAssistantMessage(`Here are your upcoming macOS reminders:\n${lines.join('\n')}`);
      return true;
    } catch {
      addAssistantMessage('I could not fetch reminders from macOS right now.');
      return true;
    }
  }

  function toSyncKey(item) {
    return `${String(item.title || '').trim().toLowerCase()}|${String(item.listName || 'Reminders').trim().toLowerCase()}`;
  }

  async function reconcileWithMacOS(force = false) {
    const now = Date.now();
    if (!force && now - state.lastSyncAt < 25000) return;
    state.lastSyncAt = now;
    try {
      const res = await fetch('/api/reminders/macos/upcoming');
      if (!res.ok) return;
      const payload = await res.json();
      const items = Array.isArray(payload.reminders) ? payload.reminders : [];
      const macKeys = new Set(items.map((item) => toSyncKey(item)));

      let changed = false;
      for (const reminder of state.reminders) {
        if (reminder.completed) continue;
        // For existing reminders created before sync metadata existed, treat as synced.
        const isTracked = reminder.syncedToMac !== false;
        if (!isTracked) continue;
        const key = toSyncKey(reminder);
        if (!macKeys.has(key)) {
          reminder.completed = true;
          reminder.notified = true;
          changed = true;
        }
      }

      if (changed) {
        save();
        render();
      }
    } catch {
      // Silent: local reminders continue to work even if sync check fails.
    }
  }

  async function handleDraftAnswer(text) {
    if (isCancelIntent(text)) {
      state.draft = null;
      addAssistantMessage('Okay, cancelled this reminder setup.');
      return true;
    }

    if (!state.draft.title) {
      if (isSkipIntent(text)) {
        state.draft.title = 'Untitled reminder';
        addAssistantMessage('No problem. I will use "Untitled reminder". What time is it? Example: today 6:30 pm');
        return true;
      }
      state.draft.title = text.trim() || 'Untitled reminder';
      addAssistantMessage('What time is it? Example: today 6:30 pm');
      return true;
    }

    if (!state.draft.dueAt) {
      if (isSkipIntent(text)) {
        const defaultDue = Date.now() + 60 * 60 * 1000;
        state.draft.dueAt = defaultDue;
        addAssistantMessage('Got it. I will set it for 1 hour from now. Who is it with? (or type "skip")');
        return true;
      }
      const dueAt = parseDateTime(text);
      if (!dueAt) {
        addAssistantMessage('I could not read that time. Please share like "today 7 pm" or "tomorrow 9:30 am".');
        return true;
      }
      state.draft.dueAt = dueAt;
      addAssistantMessage('Who is it with? (or type "skip")');
      return true;
    }

    if (state.draft.withWhom == null) {
      state.draft.withWhom = text.toLowerCase() === 'skip' ? '' : text;
      addAssistantMessage('Any notes? (or type "skip")');
      return true;
    }

    if (state.draft.notes == null) {
      state.draft.notes = text.toLowerCase() === 'skip' ? '' : text;
      addAssistantMessage(`Which macOS reminder list? Options: ${state.macLists.join(', ')} (or type "skip")`);
      return true;
    }

    if (state.draft.listName == null) {
      if (text.toLowerCase() === 'skip') {
        state.draft.listName = 'Reminders';
      } else {
        const selected = state.macLists.find((name) => name.toLowerCase() === text.toLowerCase());
        if (!selected) {
          addAssistantMessage(`Please choose one list: ${state.macLists.join(', ')}, or type "skip".`);
          return true;
        }
        state.draft.listName = selected;
      }
      addAssistantMessage('How many minutes before should I alert? (0 for exact time)');
      return true;
    }

    const leadMinutes = parseLeadMinutes(text);
    if (isSkipIntent(text)) {
      state.draft.leadMinutes = 0;
      await finishDraft();
      return true;
    }
    if (leadMinutes == null || leadMinutes < 0) {
      addAssistantMessage('Please share a valid number of minutes, like 10, 30, or 0.');
      return true;
    }
    state.draft.leadMinutes = leadMinutes;
    await finishDraft();
    return true;
  }

  function startDraft() {
    state.draft = { title: '', dueAt: null, withWhom: null, notes: null, listName: null, leadMinutes: null };
    addAssistantMessage('Sure. What is the appointment title?');
  }

  async function handleUserInput(text) {
    if (isShowRemindersIntent(text)) {
      await reconcileWithMacOS(true);
      return showMacReminders();
    }
    const handledDone = await markDoneByText(text);
    if (handledDone) return true;
    if (state.draft) return handleDraftAnswer(text);
    if (!detectReminderIntent(text)) return false;
    const quick = parseQuickReminder(text);
    if (quick) {
      state.draft = {
        title: quick.title,
        dueAt: quick.dueAt,
        withWhom: '',
        notes: '',
        listName: 'Reminders',
        leadMinutes: 0
      };
      await finishDraft();
      return true;
    }
    startDraft();
    return true;
  }

  function init() {
    try {
      state.reminders = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      if (!Array.isArray(state.reminders)) state.reminders = [];
    } catch {
      state.reminders = [];
      showError('Could not load reminders from local storage.');
    }

    ensureNotificationPermission();
    render();
    state.reminders.filter((item) => !item.notified && !item.completed).forEach(schedule);
    loadMacLists();
    reconcileWithMacOS(true);
    window.setInterval(() => {
      reconcileWithMacOS(false);
    }, 30000);
  }

  return {
    init,
    handleUserInput,
    resetDraft: () => { state.draft = null; }
  };
}
