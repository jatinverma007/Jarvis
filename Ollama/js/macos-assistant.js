const CLIPBOARD_KEY = 'jarvis_clipboard_history_v1';
const ALIASES_KEY = 'jarvis_command_aliases_v1';

function parseCalendarCreate(text) {
  const match = text.match(/(?:create|add)\s+(?:calendar\s+)?event\s+(.+?)\s+(?:at|on)\s+(.+)/i);
  if (!match) return null;
  return { title: match[1].trim(), startText: match[2].trim() };
}

function parseMailCompose(text) {
  const match = text.match(/(?:compose|draft|send)\s+email\s+to\s+(.+?)\s+subject\s+(.+?)\s+body\s+([\s\S]+)/i);
  if (!match) return null;
  return { to: match[1].trim(), subject: match[2].trim(), body: match[3].trim() };
}

function parseMessage(text) {
  const match = text.match(/(?:message|imessage|text)\s+(.+?)\s*:\s*([\s\S]+)/i);
  if (!match) return null;
  return { to: match[1].trim(), text: match[2].trim() };
}

function parsePathPair(text) {
  const match = text.match(/from\s+(.+?)\s+to\s+(.+)/i);
  if (!match) return null;
  return { src: match[1].trim(), dest: match[2].trim() };
}

function parseQuoted(text) {
  const match = text.match(/"([^"]+)"/);
  if (match) return match[1].trim();
  return null;
}

function isDirectAddress(value) {
  const normalized = value.trim();
  return /@/.test(normalized) || /[0-9]{7,}/.test(normalized.replace(/\D/g, ''));
}

function parseFileSearchRequest(text) {
  const raw = text.replace(/^find file:?/i, '').replace(/^search file:?/i, '').trim();
  if (!raw) return null;
  let query = raw;
  let extension = null;
  let maxAgeDays = null;

  const daysMatch = raw.match(/\blast\s+(\d{1,3})\s+days?\b/i);
  if (daysMatch) {
    maxAgeDays = Number(daysMatch[1]);
    query = query.replace(daysMatch[0], '').trim();
  }
  const extMatch = raw.match(/\b(pdf|docx|doc|txt|md|js|py|json|csv|xlsx|pptx|png|jpg|jpeg)\b/i);
  if (extMatch) {
    extension = extMatch[1].toLowerCase();
    query = query.replace(new RegExp(`\\b${extMatch[1]}\\b`, 'i'), '').trim();
  }
  if (!query) query = raw;
  return { query, extension, maxAgeDays };
}

function splitChainedCommands(text) {
  if (!/\sand\s/i.test(text)) return null;
  const parts = text.split(/\s+and\s+/i).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const commandLike = /^(open|find|search|create|set|wifi|bluetooth|dnd|run|message|compose|send|save|append|switch|quit|focus|play|pause|next|show)\b/i;
  if (!parts.every((part) => commandLike.test(part))) return null;
  return parts;
}

function getFileFromLastSearch(state, index1Based) {
  if (!Array.isArray(state.lastFileSearch) || state.lastFileSearch.length === 0) return null;
  const idx = Number(index1Based) - 1;
  if (!Number.isInteger(idx) || idx < 0 || idx >= state.lastFileSearch.length) return null;
  return state.lastFileSearch[idx];
}

async function callOllamaOnce({ model, messages }) {
  const res = await fetch('/api/ollama/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, stream: false })
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  const json = await res.json();
  return json.message?.content || '';
}

async function callMac(action, args = {}) {
  const res = await fetch('/api/macos/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, args })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    if (data.escalated && data.card) {
      const card = data.card;
      throw new Error(
        `Escalated: ${card.what_happened || 'Unknown error'}\nDiagnosis: ${card.diagnosis || '-'}\nSuggested fix: ${card.suggested_fix || '-'}`
      );
    }
    throw new Error(data.error || `Failed: ${action}`);
  }
  return data;
}

function formatEvent(event) {
  return `${event.title} at ${event.start}`;
}

function normalizeAppName(name) {
  const normalized = name.trim().toLowerCase();
  if (normalized === 'vscode' || normalized === 'vs code' || normalized === 'visual studio code') {
    return 'Visual Studio Code';
  }
  return name.trim();
}

function macHelpText() {
  return [
    'macOS commands you can use:',
    '',
    'Calendar:',
    '- what\'s my schedule today',
    '- what\'s my next meeting',
    '- create event <title> at <time>',
    '',
    'Notes:',
    '- save note: <text>',
    '- search notes: <query>',
    '- append note <title>: <text>',
    '',
    'Messages / Mail:',
    '- message <contact>: <text>',
    '- if multiple contacts match, choose by number',
    '- unread mail',
    '- compose email to <email> subject <subject> body <body>',
    '- send email to <email> subject <subject> body <body>',
    '',
    'System:',
    '- battery status',
    '- wifi on | wifi off',
    '- bluetooth on | bluetooth off',
    '- set volume <0-100>',
    '- set brightness <0-100>',
    '- dnd on | dnd off',
    '',
    'Clipboard:',
    '- save clipboard',
    '- show clipboard history',
    '- paste last code snippet',
    '',
    'Finder / Files:',
    '- open downloads',
    '- find file <name>',
    '- find file <name> pdf last 7 days',
    '- reveal file <number>',
    '- copy path <number>',
    '- open folder <number>',
    '- search inside files "<keyword>"',
    '- summarize file <number>',
    '- open file <number>',
    '- open this file',
    '- open folder <path>',
    '- create folder <path>',
    '- create file <path>',
    '- move file from <src> to <dest>',
    '- rename file <path> to <new-name>',
    '',
    'Browser / Apps:',
    '- open vscode',
    '- open website <url>',
    '- summarize current tab',
    '- open app <name>',
    '- switch to <name>',
    '- quit app <name>',
    '- focus mode',
    '',
    'Notifications / Shortcuts / Media:',
    '- create alert: <text>',
    '- show unread notifications',
    '- run shortcut <name>',
    '- play | pause | next track',
    '- update ollama models',
    '- use latest ollama model',
    '',
    'Alias commands:',
    '- create alias "<name>" => <command>',
    '- run alias "<name>"',
    '- list aliases',
    '- delete alias "<name>"',
    '',
    'Safety:',
    '- Sensitive actions require confirmation: reply "yes" or "no".',
    '- You can chain commands: "open vscode and open postman".'
  ].join('\n');
}

export function createMacAssistantController({ addAssistantMessage, dom, syncModels }) {
  const state = {
    pendingConfirm: null,
    pendingContactChoice: null,
    clipboardHistory: [],
    aliases: {},
    lastFileSearch: []
  };

  function saveClipboard() {
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(state.clipboardHistory.slice(0, 20)));
  }

  function loadClipboard() {
    try {
      const items = JSON.parse(localStorage.getItem(CLIPBOARD_KEY) || '[]');
      state.clipboardHistory = Array.isArray(items) ? items : [];
    } catch {
      state.clipboardHistory = [];
    }
  }

  function saveAliases() {
    localStorage.setItem(ALIASES_KEY, JSON.stringify(state.aliases));
  }

  function loadAliases() {
    try {
      const items = JSON.parse(localStorage.getItem(ALIASES_KEY) || '{}');
      state.aliases = items && typeof items === 'object' ? items : {};
    } catch {
      state.aliases = {};
    }
  }

  function requestConfirm(label, action, args) {
    state.pendingConfirm = { label, action, args };
    addAssistantMessage(`Please confirm: ${label}\nReply with "yes" to continue or "no" to cancel.`);
    return true;
  }

  async function handleConfirmation(text) {
    const normalized = text.trim().toLowerCase();
    if (!state.pendingConfirm) return false;
    if (normalized === 'yes' || normalized === 'confirm') {
      const run = state.pendingConfirm;
      state.pendingConfirm = null;
      try {
        const result = await callMac(run.action, run.args);
        addAssistantMessage(result.message || `Done: ${run.label}`);
      } catch (err) {
        addAssistantMessage(`Failed: ${err.message}`);
      }
      return true;
    }
    if (normalized === 'no' || normalized === 'cancel') {
      const label = state.pendingConfirm.label;
      state.pendingConfirm = null;
      addAssistantMessage(`Cancelled: ${label}`);
      return true;
    }
    addAssistantMessage('Pending confirmation. Reply with "yes" or "no".');
    return true;
  }

  async function handleContactChoice(text) {
    if (!state.pendingContactChoice) return false;
    const normalized = text.trim().toLowerCase();
    if (normalized === 'cancel' || normalized === 'no') {
      state.pendingContactChoice = null;
      addAssistantMessage('Cancelled contact selection.');
      return true;
    }
    const idx = Number(normalized);
    if (!Number.isInteger(idx) || idx < 1 || idx > state.pendingContactChoice.contacts.length) {
      addAssistantMessage(`Choose a contact number 1-${state.pendingContactChoice.contacts.length}, or type "cancel".`);
      return true;
    }
    const selected = state.pendingContactChoice.contacts[idx - 1];
    const pending = state.pendingContactChoice;
    state.pendingContactChoice = null;

    if (pending.mode === 'message') {
      const msgPayload = { ...pending.payload, to: selected.phone || selected.email || selected.name };
      return requestConfirm(`Send iMessage to ${selected.name}: ${pending.payload.text}`, 'messages.send', msgPayload);
    }
    const mailPayload = { ...pending.payload, to: selected.email || pending.payload.to };
    if (pending.mode === 'mail.compose') {
      try {
        const data = await callMac('mail.compose', mailPayload);
        addAssistantMessage(data.message || `Mail draft created for ${selected.name}.`);
      } catch (err) {
        addAssistantMessage(`Could not create draft: ${err.message}`);
      }
      return true;
    }
    return requestConfirm(`Send email to ${selected.name} with subject "${pending.payload.subject}"`, 'mail.send', mailPayload);
  }

  async function handleUserInput(text, depth = 0) {
    if (await handleConfirmation(text)) return true;
    if (await handleContactChoice(text)) return true;
    const normalized = text.trim().toLowerCase();

    if (depth === 0) {
      const chained = splitChainedCommands(text);
      if (chained) {
        for (const cmd of chained) {
          // eslint-disable-next-line no-await-in-loop
          await handleUserInput(cmd, depth + 1);
        }
        return true;
      }
    }

    if (normalized === 'jarvis diagnose' || normalized === 'diagnose') {
      try {
        const data = await callMac('system.diagnose');
        const checks = Array.isArray(data.checks) ? data.checks : [];
        const icon = data.overall === 'ok' ? 'OK' : data.overall === 'warn' ? 'WARN' : 'FAIL';
        addAssistantMessage(`Diagnosis ${icon}:\n${checks.map((c) => `- [${c.status}] ${c.name}: ${c.detail}`).join('\n')}`);
      } catch (err) {
        addAssistantMessage(`Diagnosis failed: ${err.message}`);
      }
      return true;
    }

    const createAlias = text.match(/^create alias\s+"([^"]+)"\s*=>\s*([\s\S]+)$/i);
    if (createAlias) {
      const name = createAlias[1].trim().toLowerCase();
      const command = createAlias[2].trim();
      if (!name || !command) {
        addAssistantMessage('Alias name and command are required.');
        return true;
      }
      state.aliases[name] = command;
      saveAliases();
      addAssistantMessage(`Alias saved: "${name}" => ${command}`);
      return true;
    }

    const runAlias = text.match(/^run alias\s+"([^"]+)"$/i);
    if (runAlias) {
      const name = runAlias[1].trim().toLowerCase();
      const command = state.aliases[name];
      if (!command) {
        addAssistantMessage(`Alias not found: "${name}"`);
        return true;
      }
      addAssistantMessage(`Running alias "${name}": ${command}`);
      return handleUserInput(command);
    }

    if (normalized === 'list aliases') {
      const entries = Object.entries(state.aliases);
      if (!entries.length) {
        addAssistantMessage('No aliases saved.');
        return true;
      }
      addAssistantMessage(`Saved aliases:\n${entries.map(([name, command], i) => `${i + 1}. "${name}" => ${command}`).join('\n')}`);
      return true;
    }

    const deleteAlias = text.match(/^delete alias\s+"([^"]+)"$/i);
    if (deleteAlias) {
      const name = deleteAlias[1].trim().toLowerCase();
      if (!state.aliases[name]) {
        addAssistantMessage(`Alias not found: "${name}"`);
        return true;
      }
      delete state.aliases[name];
      saveAliases();
      addAssistantMessage(`Deleted alias "${name}".`);
      return true;
    }

    if (state.aliases[normalized]) {
      addAssistantMessage(`Running alias "${normalized}": ${state.aliases[normalized]}`);
      return handleUserInput(state.aliases[normalized]);
    }

    if (
      normalized === 'help macos'
      || normalized === 'macos help'
      || normalized === 'jarvis macos help'
      || normalized === 'help apple'
      || normalized === 'mac help'
    ) {
      addAssistantMessage(macHelpText());
      return true;
    }

    if (normalized === "what's my schedule today" || normalized === 'today schedule' || normalized.includes('calendar today')) {
      try {
        const data = await callMac('calendar.today');
        if (!data.events?.length) addAssistantMessage('No events found for today.');
        else addAssistantMessage(`Today:\n${data.events.slice(0, 8).map((e, i) => `${i + 1}. ${formatEvent(e)}`).join('\n')}`);
      } catch (err) {
        addAssistantMessage(`Could not fetch calendar: ${err.message}`);
      }
      return true;
    }

    if (normalized.includes('next meeting') || normalized.includes('next event')) {
      try {
        const data = await callMac('calendar.next');
        addAssistantMessage(data.event ? `Your next meeting is ${formatEvent(data.event)}.` : 'No upcoming event found.');
      } catch (err) {
        addAssistantMessage(`Could not fetch next meeting: ${err.message}`);
      }
      return true;
    }

    const calendarCreate = parseCalendarCreate(text);
    if (calendarCreate) {
      const start = new Date(calendarCreate.startText);
      if (Number.isNaN(start.getTime())) {
        addAssistantMessage('Could not parse event time. Example: create event Team Sync at tomorrow 5pm');
        return true;
      }
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      return requestConfirm(`Create calendar event "${calendarCreate.title}" at ${start.toString()}`, 'calendar.create', {
        title: calendarCreate.title,
        start: start.toLocaleString(),
        end: end.toLocaleString()
      });
    }

    if (normalized.startsWith('save note') || normalized.startsWith('quick note')) {
      const body = text.replace(/^save note:?/i, '').replace(/^quick note:?/i, '').trim();
      if (!body) {
        addAssistantMessage('Please include note text.');
        return true;
      }
      try {
        const data = await callMac('notes.capture', { text: body });
        addAssistantMessage(data.message || 'Note saved.');
      } catch (err) {
        addAssistantMessage(`Could not save note: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('search notes')) {
      const query = text.replace(/^search notes:?/i, '').trim();
      if (!query) {
        addAssistantMessage('Please provide a search query.');
        return true;
      }
      try {
        const data = await callMac('notes.search', { query });
        if (!data.results?.length) addAssistantMessage('No matching notes found.');
        else addAssistantMessage(`Found:\n${data.results.map((r, i) => `${i + 1}. ${r.title} — ${r.snippet}`).join('\n')}`);
      } catch (err) {
        addAssistantMessage(`Notes search failed: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('append note')) {
      const match = text.match(/append note\s+(.+?)\s*:\s*([\s\S]+)/i);
      if (!match) {
        addAssistantMessage('Use: append note <title>: <text>');
        return true;
      }
      try {
        const data = await callMac('notes.append', { title: match[1].trim(), text: match[2].trim() });
        addAssistantMessage(data.message || 'Note appended.');
      } catch (err) {
        addAssistantMessage(`Could not append note: ${err.message}`);
      }
      return true;
    }

    const msg = parseMessage(text);
    if (msg) {
      if (!isDirectAddress(msg.to)) {
        try {
          const data = await callMac('contacts.search', { query: msg.to });
          const contacts = Array.isArray(data.contacts) ? data.contacts.filter((c) => c.phone || c.email) : [];
          if (contacts.length > 1) {
            state.pendingContactChoice = { mode: 'message', contacts, payload: msg };
            addAssistantMessage(`I found multiple contacts for "${msg.to}". Reply with number:\n${contacts.map((c, i) => `${i + 1}. ${c.name} ${c.phone ? `(${c.phone})` : ''}`).join('\n')}`);
            return true;
          }
          if (contacts.length === 1) {
            const only = contacts[0];
            msg.to = only.phone || only.email || only.name;
            return requestConfirm(`Send iMessage to ${only.name}: ${msg.text}`, 'messages.send', msg);
          }
        } catch {
          // Fallback to backend resolve on send.
        }
      }
      return requestConfirm(`Send iMessage to ${msg.to}: ${msg.text}`, 'messages.send', msg);
    }

    if (normalized.includes('unread mail') || normalized.includes('unread email')) {
      try {
        const data = await callMac('mail.unread', { limit: 8 });
        if (!data.emails?.length) addAssistantMessage('No unread emails found.');
        else addAssistantMessage(`Unread emails:\n${data.emails.map((e, i) => `${i + 1}. ${e.subject} (${e.from})`).join('\n')}`);
      } catch (err) {
        addAssistantMessage(`Could not read mail: ${err.message}`);
      }
      return true;
    }

    const mail = parseMailCompose(text);
    if (mail) {
      const mode = normalized.startsWith('compose') || normalized.startsWith('draft') ? 'mail.compose' : 'mail.send';
      if (!isDirectAddress(mail.to)) {
        try {
          const data = await callMac('contacts.search', { query: mail.to });
          const contacts = Array.isArray(data.contacts) ? data.contacts.filter((c) => c.email) : [];
          if (contacts.length > 1) {
            state.pendingContactChoice = { mode, contacts, payload: mail };
            addAssistantMessage(`Multiple email contacts found for "${mail.to}". Reply with number:\n${contacts.map((c, i) => `${i + 1}. ${c.name} (${c.email})`).join('\n')}`);
            return true;
          }
          if (contacts.length === 1) {
            mail.to = contacts[0].email;
          }
        } catch {
          // fallback to direct flow
        }
      }
      if (normalized.startsWith('compose') || normalized.startsWith('draft')) {
        try {
          const data = await callMac('mail.compose', mail);
          addAssistantMessage(data.message || 'Mail draft created.');
        } catch (err) {
          addAssistantMessage(`Could not create draft: ${err.message}`);
        }
        return true;
      }
      return requestConfirm(`Send email to ${mail.to} with subject "${mail.subject}"`, 'mail.send', mail);
    }

    if (normalized.includes('battery status')) {
      try {
        const data = await callMac('system.battery');
        addAssistantMessage(`Battery: ${data.battery}`);
      } catch (err) {
        addAssistantMessage(`Could not read battery: ${err.message}`);
      }
      return true;
    }

    if (normalized.includes('wifi on')) return requestConfirm('Turn Wi-Fi ON', 'system.wifi', { state: 'on' });
    if (normalized.includes('wifi off')) return requestConfirm('Turn Wi-Fi OFF', 'system.wifi', { state: 'off' });
    if (normalized.includes('bluetooth on')) return requestConfirm('Turn Bluetooth ON', 'system.bluetooth', { state: 'on' });
    if (normalized.includes('bluetooth off')) return requestConfirm('Turn Bluetooth OFF', 'system.bluetooth', { state: 'off' });
    if (normalized.includes('dnd on') || normalized.includes('do not disturb on')) return requestConfirm('Enable DND', 'system.dnd', { state: 'on' });
    if (normalized.includes('dnd off') || normalized.includes('do not disturb off')) return requestConfirm('Disable DND', 'system.dnd', { state: 'off' });

    const vol = normalized.match(/(?:set )?volume(?: to)?\s+(\d{1,3})/i);
    if (vol) return requestConfirm(`Set volume to ${vol[1]}%`, 'system.volume', { level: Number(vol[1]) });
    const bright = normalized.match(/(?:set )?brightness(?: to)?\s+(\d{1,3})/i);
    if (bright) return requestConfirm(`Set brightness to ${bright[1]}%`, 'system.brightness', { level: Number(bright[1]) });

    if (normalized === 'save clipboard' || normalized === 'save copied text') {
      try {
        const data = await callMac('clipboard.read');
        const textValue = (data.text || '').trim();
        if (!textValue) {
          addAssistantMessage('Clipboard is empty.');
          return true;
        }
        state.clipboardHistory.unshift(textValue);
        state.clipboardHistory = state.clipboardHistory.slice(0, 20);
        saveClipboard();
        addAssistantMessage('Saved current clipboard to history.');
      } catch (err) {
        addAssistantMessage(`Clipboard read failed: ${err.message}`);
      }
      return true;
    }

    if (normalized.includes('show clipboard history') || normalized.includes('last code snippet')) {
      if (!state.clipboardHistory.length) addAssistantMessage('Clipboard history is empty.');
      else addAssistantMessage(`Clipboard history:\n${state.clipboardHistory.slice(0, 5).map((item, i) => `${i + 1}. ${item.slice(0, 120)}`).join('\n')}`);
      return true;
    }

    if (normalized.startsWith('paste last code snippet')) {
      if (!state.clipboardHistory.length) {
        addAssistantMessage('No saved clipboard snippet.');
        return true;
      }
      try {
        await callMac('clipboard.write', { text: state.clipboardHistory[0] });
        addAssistantMessage('Copied last snippet back to clipboard.');
      } catch (err) {
        addAssistantMessage(`Could not update clipboard: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('open downloads')) {
      try {
        const data = await callMac('finder.open', { path: '~/Downloads' });
        addAssistantMessage(data.message || 'Opened Downloads.');
      } catch (err) {
        addAssistantMessage(`Could not open Downloads: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('open folder')) {
      const path = text.replace(/^open folder/i, '').trim();
      if (!path) return true;
      try {
        const data = await callMac('finder.open', { path });
        addAssistantMessage(data.message || `Opened ${path}`);
      } catch (err) {
        addAssistantMessage(`Could not open folder: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('create folder')) {
      const path = text.replace(/^create folder/i, '').trim();
      if (!path) return true;
      return requestConfirm(`Create folder ${path}`, 'file.mkdir', { path });
    }

    if (normalized.startsWith('find file') || normalized.startsWith('search file')) {
      const request = parseFileSearchRequest(text);
      if (!request?.query) {
        addAssistantMessage('Use: find file <name>');
        return true;
      }
      try {
        const data = await callMac('file.search', {
          query: request.query,
          roots: ['~/Downloads', '~/Documents'],
          limit: 20,
          extension: request.extension,
          maxAgeDays: request.maxAgeDays
        });
        const items = Array.isArray(data.items) ? data.items : [];
        state.lastFileSearch = items;
        if (!items.length) {
          addAssistantMessage(`No files found for "${request.query}" in Downloads/Documents.`);
          return true;
        }
        addAssistantMessage(`Found ${items.length} files:\n${items.map((item, i) => `${i + 1}. ${item.name}${item.sizeKb ? ` (${item.sizeKb} KB)` : ''}\n   ${item.path}`).join('\n')}`);
      } catch (err) {
        addAssistantMessage(`File search failed: ${err.message}`);
      }
      return true;
    }

    const revealMatch = normalized.match(/^reveal file\s+(\d{1,3})$/i);
    if (revealMatch) {
      const target = getFileFromLastSearch(state, revealMatch[1]);
      if (!target) {
        addAssistantMessage('No recent file search match. Use "find file <name>" first.');
        return true;
      }
      try {
        const data = await callMac('file.reveal', { path: target.path });
        addAssistantMessage(data.message || 'Revealed in Finder.');
      } catch (err) {
        addAssistantMessage(`Could not reveal file: ${err.message}`);
      }
      return true;
    }

    const copyPathMatch = normalized.match(/^copy path\s+(\d{1,3})$/i);
    if (copyPathMatch) {
      const target = getFileFromLastSearch(state, copyPathMatch[1]);
      if (!target) {
        addAssistantMessage('No recent file search match. Use "find file <name>" first.');
        return true;
      }
      try {
        await navigator.clipboard.writeText(target.path);
        addAssistantMessage('Copied path to clipboard.');
      } catch {
        addAssistantMessage(`Path: ${target.path}`);
      }
      return true;
    }

    const openFolderMatch = normalized.match(/^open folder\s+(\d{1,3})$/i);
    if (openFolderMatch) {
      const target = getFileFromLastSearch(state, openFolderMatch[1]);
      if (!target) {
        addAssistantMessage('No recent file search match. Use "find file <name>" first.');
        return true;
      }
      const folder = target.path.split('/').slice(0, -1).join('/') || '/';
      try {
        const data = await callMac('finder.open', { path: folder });
        addAssistantMessage(data.message || 'Opened folder.');
      } catch (err) {
        addAssistantMessage(`Could not open folder: ${err.message}`);
      }
      return true;
    }

    const summarizeMatch = normalized.match(/^summarize file\s+(\d{1,3})$/i);
    if (summarizeMatch) {
      const target = getFileFromLastSearch(state, summarizeMatch[1]);
      if (!target) {
        addAssistantMessage('No recent file search match. Use "find file <name>" first.');
        return true;
      }
      try {
        addAssistantMessage(`Reading ${target.name}...`);
        const read = await callMac('file.read_text', { path: target.path, maxChars: 90000 });
        addAssistantMessage('Summarizing with Ollama...');
        const summary = await callOllamaOnce({
          model: dom?.modelSelect?.value || 'llama3.2:latest',
          messages: [
            { role: 'system', content: 'Summarize the file clearly. Provide key points and any action items.' },
            { role: 'user', content: `File path: ${read.path}\n\nFile content:\n${read.text}` }
          ]
        });
        addAssistantMessage(summary || 'No summary returned.');
      } catch (err) {
        addAssistantMessage(`Could not summarize file: ${err.message}`);
      }
      return true;
    }

    const searchInside = text.match(/^search inside files\s+"([^"]+)"(?:\s+(pdf|txt|md|js|py|json|csv))?$/i)
      || text.match(/^search inside files\s+(.+)$/i);
    if (searchInside) {
      const keyword = (searchInside[1] || '').trim();
      const ext = (searchInside[2] || '').trim().toLowerCase() || null;
      if (!keyword) {
        addAssistantMessage('Use: search inside files "keyword"');
        return true;
      }
      try {
        const data = await callMac('file.search_content', {
          query: keyword,
          roots: ['~/Downloads', '~/Documents'],
          extension: ext,
          limitFiles: 20,
          limitHits: 25
        });
        const items = Array.isArray(data.items) ? data.items : [];
        if (!items.length) {
          addAssistantMessage(`No matches found for "${keyword}".`);
          return true;
        }
        addAssistantMessage(`Matches for "${keyword}":\n${items.map((hit, i) => `${i + 1}. ${hit.name}:${hit.line}\n   ${hit.path}\n   ${hit.snippet}`).join('\n')}`);
      } catch (err) {
        addAssistantMessage(`Content search failed: ${err.message}`);
      }
      return true;
    }

    const openFileByIndex = normalized.match(/^(?:open\s+file|open\s+this\s+file)\s+(\d{1,3})$/i);
    if (openFileByIndex) {
      const index = Number(openFileByIndex[1]) - 1;
      if (!state.lastFileSearch.length) {
        addAssistantMessage('No recent file search. Use "find file <name>" first.');
        return true;
      }
      if (index < 0 || index >= state.lastFileSearch.length) {
        addAssistantMessage(`Please choose a number from 1 to ${state.lastFileSearch.length}.`);
        return true;
      }
      const target = state.lastFileSearch[index];
      try {
        const data = await callMac('file.open', { path: target.path });
        addAssistantMessage(data.message || `Opened ${target.name}`);
      } catch (err) {
        addAssistantMessage(`Could not open file: ${err.message}`);
      }
      return true;
    }

    if (normalized === 'open this file') {
      if (!state.lastFileSearch.length) {
        addAssistantMessage('No recent file search. Use "find file <name>" first.');
        return true;
      }
      try {
        const target = state.lastFileSearch[0];
        const data = await callMac('file.open', { path: target.path });
        addAssistantMessage(data.message || `Opened ${target.name}`);
      } catch (err) {
        addAssistantMessage(`Could not open file: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('create file')) {
      const path = text.replace(/^create file/i, '').trim();
      if (!path) return true;
      return requestConfirm(`Create file ${path}`, 'file.create', { path });
    }

    if (normalized.startsWith('move file')) {
      const paths = parsePathPair(text);
      if (!paths) {
        addAssistantMessage('Use: move file from <source> to <destination>');
        return true;
      }
      return requestConfirm(`Move file from ${paths.src} to ${paths.dest}`, 'file.move', paths);
    }

    if (normalized.startsWith('rename file')) {
      const match = text.match(/rename file\s+(.+?)\s+to\s+(.+)/i);
      if (!match) {
        addAssistantMessage('Use: rename file <path> to <new-name>');
        return true;
      }
      return requestConfirm(`Rename ${match[1].trim()} to ${match[2].trim()}`, 'file.rename', {
        path: match[1].trim(),
        newName: match[2].trim()
      });
    }

    if (normalized.startsWith('open website') || normalized.startsWith('open url')) {
      const url = text.replace(/^open website/i, '').replace(/^open url/i, '').trim();
      if (!url) return true;
      const normalizedUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      try {
        const data = await callMac('safari.open', { url: normalizedUrl });
        addAssistantMessage(data.message || `Opened ${normalizedUrl}`);
      } catch (err) {
        addAssistantMessage(`Could not open website: ${err.message}`);
      }
      return true;
    }

    if (normalized.includes('summarize current tab')) {
      try {
        const data = await callMac('safari.current');
        if (!data.tab) addAssistantMessage('No active Safari tab found.');
        else addAssistantMessage(`Current tab: ${data.tab.title}\n${data.tab.url}\n\nSummary seed:\n${(data.tab.text || '').slice(0, 800)}`);
      } catch (err) {
        addAssistantMessage(`Could not inspect Safari tab: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('save reading link')) {
      const url = parseQuoted(text) || text.replace(/^save reading link/i, '').trim();
      if (!url) {
        addAssistantMessage('Provide a URL to save.');
        return true;
      }
      try {
        const data = await callMac('notes.capture', { text: `Reading Link: ${url}` });
        addAssistantMessage(data.message || 'Saved reading link in Notes.');
      } catch (err) {
        addAssistantMessage(`Could not save reading link: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('open app')) {
      const name = normalizeAppName(text.replace(/^open app/i, '').trim());
      if (!name) return true;
      try {
        const data = await callMac('apps.open', { name });
        addAssistantMessage(data.message || `Opened ${name}`);
      } catch (err) {
        addAssistantMessage(`Could not open app: ${err.message}`);
      }
      return true;
    }

    if (
      normalized === 'open vscode'
      || normalized === 'launch vscode'
      || normalized === 'open vs code'
      || normalized === 'launch vs code'
    ) {
      const name = 'Visual Studio Code';
      try {
        const data = await callMac('apps.open', { name });
        addAssistantMessage(data.message || `Opened ${name}`);
      } catch (err) {
        addAssistantMessage(`Could not open app: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('open ')) {
      const maybeApp = normalizeAppName(text.replace(/^open\s+/i, '').trim());
      if (!maybeApp || maybeApp.includes('website ') || maybeApp.includes('url ') || maybeApp === 'downloads' || maybeApp.startsWith('folder ')) {
        return false;
      }
      try {
        const data = await callMac('apps.open', { name: maybeApp });
        addAssistantMessage(data.message || `Opened ${maybeApp}`);
      } catch (err) {
        addAssistantMessage(`Could not open app: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('switch to')) {
      const name = text.replace(/^switch to/i, '').trim();
      if (!name) return true;
      try {
        const data = await callMac('apps.switch', { name });
        addAssistantMessage(data.message || `Switched to ${name}`);
      } catch (err) {
        addAssistantMessage(`Could not switch app: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('quit app')) {
      const name = text.replace(/^quit app/i, '').trim();
      if (!name) return true;
      return requestConfirm(`Quit app ${name}`, 'apps.quit', { name });
    }

    if (normalized.includes('focus mode')) {
      return requestConfirm('Close all apps except VS Code and Safari', 'apps.focus', { keep: ['Visual Studio Code', 'Safari'] });
    }

    if (normalized.startsWith('show unread notifications')) {
      try {
        const data = await callMac('notifications.unread');
        addAssistantMessage(data.message || 'No unread notifications response.');
      } catch (err) {
        addAssistantMessage(`Could not get notifications: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('create alert')) {
      const body = text.replace(/^create alert:?/i, '').trim();
      if (!body) return true;
      try {
        const data = await callMac('notifications.alert', { title: 'Jarvis', body });
        addAssistantMessage(data.message || 'Alert created.');
      } catch (err) {
        addAssistantMessage(`Could not create alert: ${err.message}`);
      }
      return true;
    }

    if (normalized.startsWith('run shortcut')) {
      const name = text.replace(/^run shortcut/i, '').trim();
      if (!name) return true;
      try {
        const data = await callMac('shortcuts.run', { name });
        addAssistantMessage(data.message || `Shortcut run: ${name}`);
      } catch (err) {
        addAssistantMessage(`Could not run shortcut: ${err.message}`);
      }
      return true;
    }

    if (normalized === 'play' || normalized === 'music play') {
      try {
        const data = await callMac('media.control', { cmd: 'play' });
        addAssistantMessage(data.message || 'Playback started.');
      } catch (err) {
        addAssistantMessage(`Could not control media: ${err.message}`);
      }
      return true;
    }

    if (normalized === 'pause' || normalized === 'music pause') {
      try {
        const data = await callMac('media.control', { cmd: 'pause' });
        addAssistantMessage(data.message || 'Playback paused.');
      } catch (err) {
        addAssistantMessage(`Could not control media: ${err.message}`);
      }
      return true;
    }

    if (normalized.includes('next track') || normalized === 'next') {
      try {
        const data = await callMac('media.control', { cmd: 'next' });
        addAssistantMessage(data.message || 'Skipped to next track.');
      } catch (err) {
        addAssistantMessage(`Could not control media: ${err.message}`);
      }
      return true;
    }

    if (normalized.includes('coding playlist')) {
      try {
        await callMac('apps.open', { name: 'Spotify' });
        addAssistantMessage('Opened Spotify. Say: run shortcut <playlist-shortcut> to start a specific coding playlist.');
      } catch (err) {
        addAssistantMessage(`Could not open Spotify: ${err.message}`);
      }
      return true;
    }

    if (normalized === 'update ollama models' || normalized === 'update model' || normalized === 'update ollama') {
      try {
        addAssistantMessage('Updating Ollama models... this may take a while.');
        const data = await callMac('ollama.update_models');
        await syncModels?.(dom);
        if (data.latestModel && dom?.modelSelect) {
          dom.modelSelect.value = data.latestModel;
        }
        addAssistantMessage(`${data.message || 'Models updated.'}${data.latestModel ? ` Active model set to ${data.latestModel}.` : ''}`);
      } catch (err) {
        addAssistantMessage(`Could not update Ollama models: ${err.message}`);
      }
      return true;
    }

    if (normalized === 'use latest ollama model' || normalized === 'switch to latest model') {
      try {
        const data = await callMac('ollama.models');
        await syncModels?.(dom);
        if (data.latestModel && dom?.modelSelect) {
          dom.modelSelect.value = data.latestModel;
          addAssistantMessage(`Switched to latest available model: ${data.latestModel}`);
        } else {
          addAssistantMessage('No Ollama models found.');
        }
      } catch (err) {
        addAssistantMessage(`Could not switch model: ${err.message}`);
      }
      return true;
    }

    return false;
  }

  function init() {
    loadClipboard();
    loadAliases();
  }

  return {
    init,
    handleUserInput,
    resetDraft: () => {
      state.pendingConfirm = null;
      state.pendingContactChoice = null;
    }
  };
}
