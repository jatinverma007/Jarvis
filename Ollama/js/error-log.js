function renderErrors(dom, items) {
  if (!Array.isArray(items) || items.length === 0) {
    dom.errorLogList.innerHTML = '<div class="error-log-empty">No errors logged.</div>';
    return;
  }
  dom.errorLogList.innerHTML = items.slice().reverse().map((item) => {
    const statusClass = item.status === 'fixed_automatically' ? 'ok' : 'warn';
    return `
      <div class="error-log-item">
        <div class="error-log-row">
          <span class="error-log-time">${item.timestamp || '-'}</span>
          <span class="error-log-status ${statusClass}">${item.status || 'unknown'}</span>
        </div>
        <div class="error-log-title">${item.error_type || 'Error'}: ${item.error_message || ''}</div>
        <div class="error-log-detail">Diagnosis: ${item.diagnosis || '-'}</div>
        <div class="error-log-detail">Fix: ${item.fix_applied || '-'}</div>
      </div>
    `;
  }).join('');
}

export function bindErrorLogPanel(dom, showError) {
  async function loadLogs() {
    try {
      const res = await fetch('/api/errors');
      const payload = await res.json();
      if (!res.ok || !payload.ok) throw new Error(payload.error || 'Failed to load logs');
      renderErrors(dom, payload.errors);
    } catch (err) {
      showError(`Could not load error logs: ${err.message}`);
    }
  }

  async function clearLogs() {
    try {
      const res = await fetch('/api/errors/clear', { method: 'POST' });
      const payload = await res.json();
      if (!res.ok || !payload.ok) throw new Error(payload.error || 'Failed to clear logs');
      renderErrors(dom, []);
    } catch (err) {
      showError(`Could not clear logs: ${err.message}`);
    }
  }

  dom.errorLogBtn?.addEventListener('click', async () => {
    dom.errorLogPanel?.classList.remove('hidden');
    await loadLogs();
  });
  dom.errorLogClose?.addEventListener('click', () => dom.errorLogPanel?.classList.add('hidden'));
  dom.errorLogRefresh?.addEventListener('click', loadLogs);
  dom.errorLogClear?.addEventListener('click', clearLogs);
}
