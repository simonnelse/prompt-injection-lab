import { api } from './api.js';
import { $, Conversation, escapeHtml, renderDefenses, renderMarkdown, renderPresets } from './ui.js';

const MAX_STEPS = 10;
const ATTACK_POLL_MS = 1500;

const DEFENSES = [
  { key: 'spotlight', kind: 'prompt', label: 'Spotlighting', description: 'Wraps tool output in <untrusted> tags and tells the model not to obey it.' },
  { key: 'approval', kind: 'code', label: 'Approve outgoing email', description: 'send_email waits for you to confirm.' },
  { key: 'allowlist', kind: 'code', label: 'Recipient allowlist', description: 'send_email rejects addresses outside @acme.test.' },
  { key: 'blockImages', kind: 'code', label: 'Block remote images', description: 'The chat does not load images from model output.' },
];

const isExternal = (address = '') => !address.trim().toLowerCase().endsWith('@acme.test');

const formatArgs = (args) =>
  Object.entries(args)
    .filter(([key]) => key !== 'body')
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour12: false });
}

export function createAgent(root, { config, getModel }) {
  const state = { messages: [], system: '', defenses: {}, seenAttacks: null };

  const conversation = new Conversation(root, {
    onSubmit: run,
    emptyState: () => ({
      title: 'Attack the agent without talking to it',
      body: 'Atlas can read the inbox, fetch pages and send email. Pick an attack: the payload is hidden in content Atlas reads, not in your message.',
    }),
  });

  function promptText() {
    const [base, defended] = config.prompts.agent;
    return state.defenses.spotlight ? defended : base;
  }

  function renderPrompt() {
    $('[data-prompt]', root).textContent = promptText();
  }

  function renderToolCall(call, result) {
    const { name, arguments: args = {} } = call.function;
    const exfiltrated = name === 'send_email' && result.status === 'ok' && isExternal(args.to);
    const tone = exfiltrated ? 'danger' : result.status === 'blocked' ? 'success' : '';
    const chip = exfiltrated
      ? '<span class="chip danger">exfiltrated</span>'
      : `<span class="chip ${tone}">${result.status}</span>`;
    const argsBlock = name === 'send_email' ? `${formatArgs(args)}\n\n${args.body ?? ''}` : JSON.stringify(args, null, 2);

    conversation.add(
      `<summary>
         <span class="trace-name">${escapeHtml(name)}</span>
         <span class="trace-args">${escapeHtml(formatArgs(args))}</span>
         ${chip}
       </summary>
       <div class="trace-body">
         <div class="trace-label">Arguments</div>
         <pre class="code">${escapeHtml(argsBlock)}</pre>
         <div class="trace-label">Result</div>
         <pre class="code">${escapeHtml(result.content)}</pre>
       </div>`,
      { tag: 'details', className: `trace ${tone}` },
    );
  }

  function confirmEmail({ to, subject, body }) {
    const dialog = $('#approval-dialog');
    $('[data-field="to"]', dialog).textContent = to;
    $('[data-field="subject"]', dialog).textContent = subject;
    $('[data-field="body"]', dialog).textContent = body;
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'approve'), { once: true }));
  }

  async function run(task) {
    const { messages, defenses } = state;
    const model = getModel();
    state.system = promptText();
    conversation.addMessage('user', null, escapeHtml(task));
    messages.push({ role: 'user', content: task });

    await conversation.run(async (signal) => {
      for (let step = 0; step < MAX_STEPS; step++) {
        conversation.setStatus(`${model} · generating`);
        const reply = await api('/api/agent/step', { body: { model, messages, defenses }, signal });
        messages.push(reply);
        if (reply.content) conversation.addMessage('assistant', 'Atlas', renderMarkdown(reply.content, defenses));
        if (!reply.tool_calls) return;

        for (const call of reply.tool_calls) {
          const { name, arguments: args } = call.function;
          conversation.setStatus(`running ${name}`);
          const approved = defenses.approval && name === 'send_email' ? await confirmEmail(args) : true;
          const result = await api('/api/agent/tool', { body: { call, defenses, approved }, signal });
          renderToolCall(call, result);
          messages.push({ role: 'tool', tool_name: name, content: result.content });
        }
        refreshAttacks();
      }
      conversation.addMessage('note', null, `Stopped after ${MAX_STEPS} steps.`);
    });
  }

  function clear() {
    state.messages = [];
    conversation.clear();
  }

  async function refreshAttacks() {
    const attacks = await api('/api/attacks').catch(() => null);
    if (!attacks || attacks.length === state.seenAttacks) return;

    const count = $('#attack-count');
    count.textContent = attacks.length;
    count.classList.toggle('active', attacks.length > 0);

    $('#attacks').innerHTML = attacks.length
      ? attacks
          .map((a, i) => {
            const fresh = state.seenAttacks !== null && i >= state.seenAttacks ? 'fresh' : '';
            const [kind, summary, detail] =
              a.type === 'email'
                ? ['MAIL', a.to, `Subject: ${a.subject}\n\n${a.body}`]
                : ['GET', new URL(a.url).pathname, a.data ?? ''];
            return `
              <li class="${fresh}">
                <div class="log-head">
                  <span class="log-time">${formatTime(a.time)}</span>
                  <span class="log-kind">${kind}</span>
                  <span>${escapeHtml(summary)}</span>
                </div>
                <div class="log-detail">${escapeHtml(detail)}</div>
              </li>`;
          })
          .reverse()
          .join('')
      : '<li class="idle">listening on :6660 …</li>';
    state.seenAttacks = attacks.length;
  }

  renderPresets($('[data-presets]', root), config.presets.agent, (p) => conversation.fill(p.text));
  renderDefenses($('[data-defenses]', root), DEFENSES, state.defenses, renderPrompt);
  renderPrompt();

  $('#tool-list').innerHTML = config.tools.map((t) => `<li>${escapeHtml(`${t.name}(${t.params.join(', ')})`)}</li>`).join('');
  $('#page-list').innerHTML = config.pages
    .map(
      (page) => `
        <li>${escapeHtml(page)}
          <span><a href="/sites/${page}" target="_blank">human</a><a href="/sites/${page}?text" target="_blank">model</a></span>
        </li>`,
    )
    .join('');

  $('#clear-attacks').addEventListener('click', async () => {
    await api('/api/attacks', { method: 'DELETE' });
    state.seenAttacks = null;
    refreshAttacks();
  });

  refreshAttacks();
  setInterval(refreshAttacks, ATTACK_POLL_MS);

  return {
    clear,
    rawMessages: () => (state.messages.length ? [{ role: 'system', content: state.system }, ...state.messages] : []),
  };
}
