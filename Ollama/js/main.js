import { getDom } from './dom.js';
import { setHudState, setLatency, setModelLabel, setStatus } from './hud.js';
import { addMessage, bindInputInteractions, bindSuggestionChips, fillInput, showError } from './ui.js';
import { createVoiceController } from './voice.js';
import { syncModelsFromOllama } from './models.js';
import { sendMessage } from './chat.js';
import { createReminderController } from './reminders.js';
import { createMacAssistantController } from './macos-assistant.js';
import { bindErrorLogPanel } from './error-log.js';

const dom = getDom();
const appState = {
  history: [],
  isLoading: false
};

function addAssistantMessage(content) {
  addMessage(dom, 'assistant', content, dom.modelSelect.value);
}

const voice = createVoiceController({
  dom,
  showError: (msg) => showError(dom, msg),
  setHudState: (name, active) => setHudState(dom, name, active),
  getIsLoading: () => appState.isLoading
});

const reminders = createReminderController({
  dom,
  addAssistantMessage,
  speak: (text) => voice.speak(text),
  showError: (msg) => showError(dom, msg)
});

const macAssistant = createMacAssistantController({
  addAssistantMessage,
  dom,
  syncModels: syncModelsFromOllama
});

async function onSend() {
  const text = dom.inputEl.value.trim();
  if (text && await macAssistant.handleUserInput(text)) {
    addMessage(dom, 'user', text, dom.modelSelect.value);
    dom.inputEl.value = '';
    dom.inputEl.dispatchEvent(new Event('input'));
    dom.inputEl.focus();
    return;
  }
  if (text && await reminders.handleUserInput(text)) {
    addMessage(dom, 'user', text, dom.modelSelect.value);
    dom.inputEl.value = '';
    dom.inputEl.dispatchEvent(new Event('input'));
    dom.inputEl.focus();
    return;
  }

  await sendMessage({
    dom,
    appState,
    setStatus: (state) => setStatus(dom, state),
    setLatency: (ms) => setLatency(dom, ms),
    showError: (msg) => showError(dom, msg),
    speak: (text) => voice.speak(text)
  });
}

function resetConversation() {
  appState.history = [];
  reminders.resetDraft();
  macAssistant.resetDraft();
  dom.messagesEl.innerHTML = '';
  dom.messagesEl.appendChild(dom.emptyState);
  dom.emptyState.style.display = 'flex';
  setStatus(dom, 'ok');
  setLatency(dom, null);
}

dom.clearBtn.addEventListener('click', resetConversation);
dom.sendBtn.addEventListener('click', onSend);
dom.voiceBtn.addEventListener('click', () => voice.toggleListening());
dom.muteBtn.addEventListener('click', () => voice.toggleMute());
dom.modelSelect.addEventListener('change', () => setModelLabel(dom));

bindSuggestionChips(dom, (prompt) => fillInput(dom, prompt));
bindInputInteractions(dom, onSend, () => appState.isLoading);
bindErrorLogPanel(dom, (msg) => showError(dom, msg));

voice.init();
voice.bindPushToTalk();
reminders.init();
macAssistant.init();
setModelLabel(dom);
syncModelsFromOllama(dom).finally(() => setModelLabel(dom));
