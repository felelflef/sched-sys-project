let isAiLoading = false;

const AI_ACTION_LABELS = {
  executive_summary: 'Pre-Publish Summary',
  faculty_loads: 'PTFL & PT Load Audit',
  room_usage: 'Room Usage & Vacant Slots',
  bottlenecks: 'Bottlenecks & Missing Hours',
  full_audit: 'Schedule Analysis'
};

async function runAiAnalysis(action = 'full_audit', customQuestion = '') {
  if (isAiLoading) return;

  const resultsCard = document.getElementById('aiResultsCard');
  const resultsContainer = document.getElementById('aiResultsContainer');
  const loadingIndicator = document.getElementById('aiLoadingIndicator');
  const querySummary = document.getElementById('aiQuerySummary');
  const askBtn = document.getElementById('aiAskBtn');
  const quickBtns = document.querySelectorAll('.ai-quick-chip');
  const questionInput = document.getElementById('aiQuestionInput');

  isAiLoading = true;
  if (askBtn) askBtn.disabled = true;
  quickBtns.forEach(btn => { btn.disabled = true; });

  if (resultsCard) resultsCard.style.display = 'block';
  if (loadingIndicator) loadingIndicator.style.display = 'flex';
  if (resultsContainer) resultsContainer.style.display = 'none';
  if (querySummary) querySummary.textContent = customQuestion ? `Inquiry: "${customQuestion}"` : (AI_ACTION_LABELS[action] || 'Schedule Analysis');

  try {
    let outputText = '';
    if (!csrfToken) await refreshCsrfToken();
    const res = await fetch('api/gemini_suggestions.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-CSRF-Token': csrfToken || '' },
      body: JSON.stringify({ action, question: customQuestion, term_id: getActiveAcademicContext().activeTerm.id })
    });
    const backendData = await res.json().catch(() => null);
    if (res.ok && backendData && backendData.success && backendData.data) {
      outputText = backendData.data;
    } else {
      throw new Error((backendData && (backendData.error || backendData.message)) || `AI scheduling service returned HTTP ${res.status}.`);
    }

    renderAiMarkdown(outputText || 'No insights returned.');
    if (questionInput && action === 'custom_query') {
      questionInput.value = '';
    }
  } catch (err) {
    const msg = err.message || '';
    if (msg.includes('quota') || msg.includes('ResourceExhausted')) {
      renderAiError('The AI service has reached its usage limit. Please wait a moment and try again.');
    } else {
      renderAiError(`AI Service Notice: ${msg}`);
    }
  } finally {
    isAiLoading = false;
    if (askBtn) askBtn.disabled = false;
    quickBtns.forEach(btn => { btn.disabled = false; });
    if (loadingIndicator) loadingIndicator.style.display = 'none';
    if (resultsContainer) resultsContainer.style.display = 'block';
  }
}

function renderAiMarkdown(text) {
  const container = document.getElementById('aiResultsContainer');
  if (!container) return;

  const rawLines = text.split(/\r?\n/);
  const output = [];
  let inList = false;
  let listType = null;

  function closeList() {
    if (inList) {
      output.push(listType === 'ol' ? '</ol>' : '</ul>');
      inList = false;
      listType = null;
    }
  }

  const formatInline = text => text
    .replace(/\*\*(.*?)\*\*/g, '<strong style="color:var(--text-primary); font-weight:700;">$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code style="background:#F1F3F9; padding:2px 6px; border-radius:4px; font-size:0.857rem; font-family:monospace;">$1</code>');

  for (let line of rawLines) {
    let trimmed = line.trim();

    if (!trimmed) {
      closeList();
      continue;
    }

    trimmed = escapeHtml(trimmed);

    if (/^###\s+/.test(trimmed)) {
      closeList();
      const content = formatInline(trimmed.replace(/^###\s+/, ''));
      output.push(`<h4 style="margin:16px 0 8px; color:var(--text-primary); font-size:1.071rem; font-weight:700;">${content}</h4>`);
      continue;
    }
    if (/^##\s+/.test(trimmed)) {
      closeList();
      const content = formatInline(trimmed.replace(/^##\s+/, ''));
      output.push(`<h3 style="margin:20px 0 10px; color:var(--accent-primary); font-size:1.143rem; font-weight:800; border-bottom:1px solid var(--border-subtle); padding-bottom:6px;">${content}</h3>`);
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      closeList();
      const content = formatInline(trimmed.replace(/^#\s+/, ''));
      output.push(`<h3 style="margin:20px 0 10px; color:var(--accent-primary); font-size:1.214rem; font-weight:800;">${content}</h3>`);
      continue;
    }

    const bulletMatch = trimmed.match(/^[\*\-]\s+(.*)$/);
    if (bulletMatch) {
      if (!inList || listType !== 'ul') {
        closeList();
        output.push('<ul style="padding-left:22px; margin:8px 0 14px; color:var(--text-primary);">');
        inList = true;
        listType = 'ul';
      }
      output.push(`<li style="margin-bottom:6px; line-height:1.55; font-size:0.964rem;">${formatInline(bulletMatch[1])}</li>`);
      continue;
    }

    const numMatch = trimmed.match(/^(\d+)[\.\)]\s+(.*)$/);
    if (numMatch) {
      if (!inList || listType !== 'ol') {
        closeList();
        output.push('<ol style="padding-left:22px; margin:8px 0 14px; color:var(--text-primary);">');
        inList = true;
        listType = 'ol';
      }
      output.push(`<li style="margin-bottom:6px; line-height:1.55; font-size:0.964rem;">${formatInline(numMatch[2])}</li>`);
      continue;
    }

    closeList();
    output.push(`<p style="margin:8px 0; line-height:1.6; color:var(--text-secondary); font-size:0.964rem;">${formatInline(trimmed)}</p>`);
  }

  closeList();
  container.innerHTML = output.join('\n');
}

function renderAiError(message) {
  const container = document.getElementById('aiResultsContainer');
  if (!container) return;

  container.innerHTML = `
    <div style="background:#FFF5F5; border:1px solid #FEB2B2; border-radius:8px; padding:16px; color:#C53030; display:flex; align-items:flex-start; gap:12px;">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:20px; height:20px; flex-shrink:0; margin-top:2px;"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
      <div style="flex:1;">
        <div style="font-weight:700; font-size:1rem; margin-bottom:4px;">AI Request Notice</div>
        <div style="font-size:0.929rem; line-height:1.45;">${escapeHtml(message)}</div>
      </div>
    </div>
  `;
}

function copyAiResponse() {
  const container = document.getElementById('aiResultsContainer');
  if (!container) return;
  const text = container.innerText || container.textContent;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('aiCopyBtn');
    if (btn) {
      const originalText = btn.innerHTML;
      btn.innerHTML = '✓ Copied';
      setTimeout(() => { btn.innerHTML = originalText; }, 2000);
    }
  }).catch(() => {
    alert('Unable to copy to clipboard.');
  });
}

function handleAiPromptSubmit(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('aiQuestionInput');
  if (!input) return;
  const query = input.value.trim();
  if (!query) return;
  runAiAnalysis('custom_query', query);
}

document.addEventListener('DOMContentLoaded', () => {
  try { localStorage.removeItem('sti_gemini_api_key'); } catch (e) {}
  const form = document.getElementById('aiPromptForm');
  if (form) {
    form.addEventListener('submit', handleAiPromptSubmit);
  }
});

function setAiPanelOpen(open) {
  const panel = document.getElementById('aiPanel');
  const toggle = document.getElementById('aiPanelToggle');
  if (!panel) return;
  if (panel.hidden === !open) return;
  panel.hidden = !open;
  if (toggle) toggle.setAttribute('aria-expanded', String(open));
  if (open) {
    const input = document.getElementById('aiQuestionInput');
    if (input) input.focus();
  } else if (toggle && panel.contains(document.activeElement)) {
    toggle.focus();
  }
}

function toggleAiPanel() {
  const panel = document.getElementById('aiPanel');
  setAiPanelOpen(!!(panel && panel.hidden));
}

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const panel = document.getElementById('aiPanel');
  if (!panel || panel.hidden || document.querySelector('.confirm-dialog-overlay')) return;
  setAiPanelOpen(false);
});
