export function setHudState(dom, name, active) {
  const map = {
    listening: dom.hudListening,
    thinking: dom.hudThinking,
    speaking: dom.hudSpeaking
  };
  const el = map[name];
  if (el) el.classList.toggle('active', active);
}

export function setStatus(dom, state) {
  dom.statusDot.className = '';
  if (state === 'loading') {
    dom.statusDot.classList.add('loading');
    dom.statusText.textContent = 'thinking...';
    setHudState(dom, 'thinking', true);
    return;
  }

  setHudState(dom, 'thinking', false);
  if (state === 'error') {
    dom.statusDot.classList.add('error');
    dom.statusText.textContent = 'connection error';
    return;
  }

  dom.statusText.textContent = 'localhost:11434';
}

export function setModelLabel(dom) {
  dom.hudModel.textContent = `model: ${dom.modelSelect.value}`;
}

export function setLatency(dom, ms) {
  dom.hudLatency.textContent = ms == null ? 'latency: -- ms' : `latency: ${Math.round(ms)} ms`;
}
