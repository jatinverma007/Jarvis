const MUTE_ICON = `<svg width="14" height="14" viewBox="0 0 14 14" fill="none">
  <path d="M2 5.6h2.1L7 3v8L4.1 8.4H2v-2.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>
  <path d="M8.7 5.3 11.8 8.4M11.8 5.3 8.7 8.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
</svg>`;

const SOUND_ICON = `<svg width="14" height="14" viewBox="0 0 14 14" fill="none">
  <path d="M2 5.6h2.1L7 3v8L4.1 8.4H2v-2.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>
  <path d="M9.2 5.1c.5.4.8 1 .8 1.9s-.3 1.5-.8 1.9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
</svg>`;

export function createVoiceController({ dom, showError, setHudState, getIsLoading }) {
  const state = {
    isListening: false,
    isMuted: false,
    isPushToTalk: false,
    recognition: null,
    audioUnlocked: false,
    didWarnAudio: false
  };

  function updateMuteButton() {
    dom.muteBtn.classList.toggle('muted', state.isMuted);
    dom.muteBtn.title = state.isMuted ? 'Unmute voice reply' : 'Mute voice reply';
    dom.muteBtn.innerHTML = state.isMuted ? MUTE_ICON : SOUND_ICON;
  }

  function init() {
    // iOS Safari typically blocks `speechSynthesis` until a user gesture occurs.
    // We treat the first pointer interaction as an unlock.
    document.addEventListener('pointerdown', () => {
      state.audioUnlocked = true;
    }, { once: true });

    // iOS Safari can also require a direct click on the speaker button.
    dom.muteBtn?.addEventListener('click', () => {
      state.audioUnlocked = true;
    });

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      dom.voiceBtn.disabled = true;
      dom.voiceBtn.title = 'Speech recognition not supported in this browser';
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;
    state.recognition = recognition;

    let finalText = '';
    recognition.onstart = () => {
      finalText = '';
      state.isListening = true;
      dom.voiceBtn.classList.add('active');
      setHudState('listening', true);
    };

    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const transcript = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalText += `${transcript} `;
        else interim += transcript;
      }
      dom.inputEl.value = `${finalText}${interim}`.trim();
      dom.inputEl.dispatchEvent(new Event('input'));
    };

    recognition.onend = () => {
      state.isListening = false;
      dom.voiceBtn.classList.remove('active');
      setHudState('listening', false);
      dom.inputEl.focus();
    };

    recognition.onerror = () => {
      showError('Voice input error. Please try again.');
    };

    updateMuteButton();
  }

  function toggleListening() {
    if (!state.recognition) return;
    if (state.isListening) state.recognition.stop();
    else state.recognition.start();
  }

  function toggleMute() {
    state.isMuted = !state.isMuted;
    if (state.isMuted && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      setHudState('speaking', false);
    }
    if (!state.isMuted) state.audioUnlocked = true;
    updateMuteButton();
  }

  function bindPushToTalk() {
    document.addEventListener('keydown', (event) => {
      if (event.code !== 'Space') return;
      if (event.repeat || state.isPushToTalk || getIsLoading() || !state.recognition) return;
      if (document.activeElement === dom.inputEl) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      state.isPushToTalk = true;
      if (!state.isListening) state.recognition.start();
    });

    document.addEventListener('keyup', (event) => {
      if (event.code !== 'Space') return;
      if (!state.isPushToTalk || !state.recognition) return;
      event.preventDefault();
      state.isPushToTalk = false;
      if (state.isListening) state.recognition.stop();
    });
  }

  function speak(text) {
    if (!('speechSynthesis' in window) || !text || state.isMuted) return;
    if (!state.audioUnlocked) {
      if (!state.didWarnAudio) {
        state.didWarnAudio = true;
        showError('Voice output is blocked on iPhone until you tap once. Tap anywhere on the page, then try again.');
      }
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.02;
    utterance.pitch = 1.0;
    utterance.onstart = () => setHudState('speaking', true);
    utterance.onend = () => setHudState('speaking', false);
    utterance.onerror = () => setHudState('speaking', false);
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  return {
    init,
    toggleListening,
    toggleMute,
    bindPushToTalk,
    speak
  };
}
