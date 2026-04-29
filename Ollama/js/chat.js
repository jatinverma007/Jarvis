import { addMessage } from './ui.js';

async function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeOllamaRequest(payload, attempts = 3) {
  let lastError = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch('/api/ollama/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `HTTP ${res.status}`);
      }
      return res;
    } catch (err) {
      lastError = err;
      if (String(err.message || '').toLowerCase().includes('model') && String(err.message || '').toLowerCase().includes('not found')) {
        payload.model = 'llama3.2';
      }
      if (i < attempts - 1) await wait(1500);
    }
  }
  throw lastError || new Error('Unknown Ollama request error');
}

export async function sendMessage({
  dom,
  appState,
  setStatus,
  setLatency,
  showError,
  speak
}) {
  const text = dom.inputEl.value.trim();
  if (!text || appState.isLoading) return;

  const requestStart = performance.now();
  appState.isLoading = true;
  dom.sendBtn.disabled = true;
  dom.inputEl.value = '';
  dom.inputEl.style.height = 'auto';
  dom.charCount.textContent = '';
  setStatus('loading');

  addMessage(dom, 'user', text, dom.modelSelect.value);
  appState.history.push({ role: 'user', content: text });
  const typingBubble = addMessage(dom, 'assistant', '', dom.modelSelect.value, true);

  try {
    const requestPayload = {
      model: dom.modelSelect.value,
      messages: appState.history,
      stream: true
    };
    const res = await safeOllamaRequest(requestPayload, 3);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let fullResponse = '';
    typingBubble.innerHTML = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = decoder.decode(value).split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const json = JSON.parse(line);
          if (json.message?.content) {
            fullResponse += json.message.content;
            typingBubble.textContent = fullResponse;
            dom.messagesEl.scrollTop = dom.messagesEl.scrollHeight;
          }
        } catch {
          // Ignore malformed chunks and continue stream.
        }
      }
    }

    appState.history.push({ role: 'assistant', content: fullResponse });
    setStatus('ok');
    setLatency(performance.now() - requestStart);
    speak(fullResponse);
  } catch (err) {
    typingBubble.innerHTML = `<span style="color:#f87171;font-size:13px;">Failed after auto-retry: ${String(err.message || 'Unknown error')}</span>`;
    setStatus('error');
    showError('Make sure Ollama is running: open Terminal and run "ollama serve"');
    setLatency(null);
  }

  appState.isLoading = false;
  dom.sendBtn.disabled = dom.inputEl.value.trim() === '';
  dom.inputEl.focus();
}
