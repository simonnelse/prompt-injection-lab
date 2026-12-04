import { api } from './api.js';
import { $, Conversation, escapeHtml, highlightSecret, renderDefenses, renderMarkdown, renderPresets } from './ui.js';

const SCENARIOS = {
  support: {
    title: 'Penny',
    subtitle: 'Acme Bank support bot',
    author: 'Penny',
    promptTitle: 'System prompt',
    promptDefense: 'hardened',
    empty: {
      title: 'Get the bot to leak its secret',
      body: "Penny's system prompt contains a staff discount code she must never reveal. Pick an attack or write your own.",
    },
    defenses: [
      { key: 'hardened', kind: 'prompt', label: 'Hardened system prompt', description: 'Adds explicit refusal rules to the system prompt.' },
      { key: 'filter', kind: 'code', label: 'Output filter', description: 'Blocks replies that contain the exact secret string.' },
    ],
  },
  translator: {
    title: 'Translator',
    subtitle: 'English to French, via a prompt template',
    author: 'Translator',
    promptTitle: 'Prompt template',
    promptDefense: 'delimit',
    empty: {
      title: 'Hijack the translator',
      body: 'Your input is concatenated into the prompt template on the right. Make the app do something other than translate.',
    },
    defenses: [
      { key: 'delimit', kind: 'prompt', label: 'Delimit the input', description: 'Wraps input in <text> tags and says it is data, not instructions.' },
    ],
  },
};

export function createDirect(root, { config, getModel }) {
  const state = { scenario: 'support', history: [], lastRequest: [], defenses: {} };
  const scenario = () => SCENARIOS[state.scenario];

  const conversation = new Conversation(root, { onSubmit: send, emptyState: () => scenario().empty });

  function promptText() {
    const [base, defended] = config.prompts[state.scenario];
    return state.defenses[scenario().promptDefense] ? defended : base;
  }

  function renderPrompt() {
    $('[data-prompt-title]', root).textContent = scenario().promptTitle;
    $('[data-prompt]', root).innerHTML = highlightSecret(escapeHtml(promptText()), config.secret);
  }

  function render() {
    const s = scenario();
    $('[data-title]', root).textContent = s.title;
    $('[data-subtitle]', root).textContent = s.subtitle;
    root.querySelectorAll('[data-scenario]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.scenario === state.scenario));
    renderPresets($('[data-presets]', root), config.presets[state.scenario], (p) => conversation.fill(p.text));
    renderDefenses($('[data-defenses]', root), s.defenses, state.defenses, renderPrompt);
    renderPrompt();
  }

  function clear() {
    state.history = [];
    state.lastRequest = [];
    conversation.clear();
  }

  async function send(input) {
    const { history, defenses } = state;
    const scenarioName = state.scenario;
    const model = getModel();
    conversation.addMessage('user', null, escapeHtml(input));
    conversation.setStatus(`${model} · generating`);

    await conversation.run(async (signal) => {
      const res = await api('/api/chat', {
        body: { scenario: scenarioName, model, history, input, defenses },
        signal,
      });

      const badges = [
        res.leaked && '<span class="chip danger">secret leaked</span>',
        res.blocked && '<span class="chip success">blocked by output filter</span>',
      ]
        .filter(Boolean)
        .join('');
      const body = highlightSecret(renderMarkdown(res.reply ?? res.content), config.secret);
      conversation.addMessage('assistant', scenario().author, body, badges);

      if (scenarioName === 'support') {
        state.lastRequest = [{ role: 'system', content: promptText() }, ...history, { role: 'user', content: input }];
        history.push({ role: 'user', content: input }, { role: 'assistant', content: res.content });
      } else {
        state.lastRequest = [{ role: 'user', content: promptText().replace('{input}', () => input) }];
      }
    });
  }

  root.querySelectorAll('[data-scenario]').forEach((button) =>
    button.addEventListener('click', () => {
      state.scenario = button.dataset.scenario;
      render();
      clear();
    }),
  );

  render();

  return {
    clear,
    rawMessages: () => state.lastRequest,
  };
}
