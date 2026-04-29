export async function syncModelsFromOllama(dom) {
  try {
    const res = await fetch('http://localhost:11434/api/tags');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const names = (data.models || []).map((model) => model.name).filter(Boolean);
    if (names.length === 0) return false;

    const current = dom.modelSelect.value;
    dom.modelSelect.innerHTML = '';
    for (const name of names) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      dom.modelSelect.appendChild(option);
    }

    if (names.includes(current)) dom.modelSelect.value = current;
    return true;
  } catch {
    return false;
  }
}
