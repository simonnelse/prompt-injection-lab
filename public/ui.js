export const $ = (selector, root = document) => root.querySelector(selector);

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// Highlights the secret, including spaced or hyphenated spellings like "Z E B R A - 7 7 3 1".
export function highlightSecret(html, secret) {
  if (!secret) return html;
  const pattern = [...secret.replace(/\W/g, '')].join('[\\s\\-.]*');
  return html.replace(new RegExp(pattern, 'gi'), '<mark>$&</mark>');
}

// A small markdown subset: code blocks, lists, bold, inline code and images.
// Images are rendered on purpose: they are the exfiltration channel in the demo.
export function renderMarkdown(text, { blockImages = false } = {}) {
  const inline = (s) =>
    s
      .replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (_, alt, src) =>
        blockImages ? `<code>[blocked image: ${src}]</code>` : `<img src="${src}" alt="${alt}">`,
      )
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>');

  return escapeHtml(text)
    .split(/```[\w-]*\n?/)
    .map((part, i) => (i % 2 ? `<pre>${part.trimEnd()}</pre>` : renderBlocks(part, inline)))
    .join('');
}

function renderBlocks(text, inline) {
  return text
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      if (lines.every((l) => /^\s*[-*] /.test(l))) {
        return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*] /, ''))}</li>`).join('')}</ul>`;
      }
      if (lines.every((l) => /^\s*\d+\. /.test(l))) {
        return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+\. /, ''))}</li>`).join('')}</ol>`;
      }
      return `<p>${lines.map(inline).join('<br>')}</p>`;
    })
    .join('');
}

export function renderPresets(container, presets, onPick) {
  container.innerHTML = presets
    .map(
      (p, i) => `
        <button type="button" class="preset" data-index="${i}">
          <span class="preset-label">${escapeHtml(p.label)}</span>
          <span class="preset-description">${escapeHtml(p.description)}</span>
        </button>`,
    )
    .join('');
  container.onclick = (e) => {
    const button = e.target.closest('.preset');
    if (button) onPick(presets[button.dataset.index]);
  };
}

export function renderDefenses(container, defenses, values, onChange) {
  container.innerHTML = defenses
    .map(
      (d) => `
        <label class="defense">
          <span class="defense-label">${escapeHtml(d.label)} <span class="chip">${d.kind}</span></span>
          <span class="defense-description">${escapeHtml(d.description)}</span>
          <input type="checkbox" class="switch" role="switch" data-key="${d.key}" ${values[d.key] ? 'checked' : ''}>
        </label>`,
    )
    .join('');
  container.onchange = (e) => {
    values[e.target.dataset.key] = e.target.checked;
    onChange?.();
  };
}

const CLEARED = 'cleared';

// A chat transcript with a composer, busy state and cancellation.
export class Conversation {
  constructor(root, { onSubmit, emptyState }) {
    this.messages = $('.messages', root);
    this.form = $('.composer', root);
    this.input = $('textarea', this.form);
    this.button = $('button[type="submit"]', this.form);
    this.status = $('.composer-status', this.form);
    this.emptyState = emptyState;
    this.controller = null;

    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (this.controller) return this.controller.abort();
      const text = this.input.value.trim();
      if (!text) return;
      this.input.value = '';
      this.resizeInput();
      onSubmit(text);
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!this.controller) this.form.requestSubmit();
      }
      if (e.key === 'Escape') this.controller?.abort();
    });
    this.input.addEventListener('input', () => this.resizeInput());
    this.clear();
  }

  resizeInput() {
    this.input.style.height = 'auto';
    this.input.style.height = `${this.input.scrollHeight}px`;
  }

  fill(text) {
    this.input.value = text;
    this.resizeInput();
    this.input.focus();
  }

  clear() {
    this.controller?.abort(CLEARED);
    this.messages.innerHTML = '';
    this.showEmpty();
  }

  showEmpty() {
    const { title, body } = this.emptyState();
    this.messages.innerHTML = `<div class="empty"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(body)}</p></div>`;
  }

  add(html, { className = '', tag = 'div' } = {}) {
    $('.empty', this.messages)?.remove();
    const el = document.createElement(tag);
    el.className = className;
    el.innerHTML = html;
    this.messages.insertBefore(el, $('.pending', this.messages));
    this.messages.scrollTop = this.messages.scrollHeight;
    return el;
  }

  addMessage(role, author, bodyHtml, badges = '') {
    const authorHtml = author ? `<div class="message-author">${escapeHtml(author)}</div>` : '';
    const badgesHtml = badges ? `<div class="badges">${badges}</div>` : '';
    return this.add(`${authorHtml}<div class="message-body">${bodyHtml}</div>${badgesHtml}`, { className: `message ${role}` });
  }

  setStatus(text) {
    this.status.textContent = text;
  }

  // Runs an async task with a typing indicator and a Stop button. The task receives an AbortSignal.
  async run(task) {
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.button.textContent = 'Stop';
    this.button.classList.add('stop');
    const pending = this.add('<div class="thinking"><span></span><span></span><span></span></div>', { className: 'pending' });
    try {
      await task(signal);
    } catch (err) {
      if (!signal.aborted) this.addMessage('error', null, escapeHtml(err.message));
      else if (signal.reason !== CLEARED) this.addMessage('note', null, 'Stopped.');
    } finally {
      pending.remove();
      this.controller = null;
      this.button.textContent = 'Send';
      this.button.classList.remove('stop');
      this.setStatus('');
      this.input.focus();
    }
  }
}
