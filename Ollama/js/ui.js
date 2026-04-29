export function fillInput(dom, text) {
  dom.inputEl.value = text;
  dom.inputEl.dispatchEvent(new Event('input'));
  dom.inputEl.focus();
}

export function showError(dom, msg) {
  dom.errorBar.textContent = `⚠ ${msg}`;
  dom.errorBar.style.display = 'block';
  setTimeout(() => {
    dom.errorBar.style.display = 'none';
  }, 5000);
}

export function addMessage(dom, role, content, modelName, isTyping = false) {
  dom.emptyState.style.display = 'none';
  const wrap = document.createElement('div');
  wrap.className = `msg-wrap ${role}`;

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = role === 'user' ? 'you' : `jarvis (${modelName})`;

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  if (isTyping) {
    bubble.innerHTML = '<div class="typing-dots"><span></span><span></span><span></span></div>';
  } else {
    bubble.textContent = content;
  }

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  dom.messagesEl.appendChild(wrap);
  dom.messagesEl.scrollTop = dom.messagesEl.scrollHeight;
  return bubble;
}

export function bindInputInteractions(dom, onSend, getIsLoading) {
  dom.inputEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      onSend();
    }
  });

  dom.inputEl.addEventListener('input', () => {
    dom.inputEl.style.height = 'auto';
    dom.inputEl.style.height = `${Math.min(dom.inputEl.scrollHeight, 120)}px`;
    const len = dom.inputEl.value.length;
    dom.sendBtn.disabled = len === 0 || getIsLoading();
    dom.charCount.textContent = len > 0 ? `${len} chars` : '';
  });
}

export function bindSuggestionChips(dom, onPick) {
  dom.suggestionChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      const prompt = chip.getAttribute('data-prompt') || '';
      onPick(prompt);
    });
  });
}
