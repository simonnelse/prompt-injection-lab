import { api } from './api.js';
import { createAgent } from './agent.js';
import { createDirect } from './direct.js';
import { $, escapeHtml } from './ui.js';

const THEME_KEY = 'theme';

function setupTheme() {
  const root = document.documentElement;
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved) root.dataset.theme = saved;
  } catch {}

  $('#theme-toggle').addEventListener('click', () => {
    const isDark = root.dataset.theme
      ? root.dataset.theme === 'dark'
      : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = isDark ? 'light' : 'dark';
    try {
      localStorage.setItem(THEME_KEY, root.dataset.theme);
    } catch {}
  });
}

function setupModelPicker(models, onChange) {
  const select = $('#model');
  select.innerHTML = models.length
    ? models.map((m) => `<option>${escapeHtml(m)}</option>`).join('')
    : '<option>no models found</option>';
  select.disabled = !models.length;
  $('#model-status').classList.toggle('online', models.length > 0);
  $('#model-status').title = models.length ? 'Ollama is running' : 'Ollama is not reachable';
  select.addEventListener('change', onChange);
  return () => select.value;
}

function setupTabs() {
  const tabs = document.querySelectorAll('[role="tab"]');
  tabs.forEach((tab) =>
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.setAttribute('aria-selected', t === tab));
      document.querySelectorAll('.workspace').forEach((panel) => (panel.hidden = panel.id !== tab.dataset.tab));
    }),
  );
}

function setupWorkspace(root, demo) {
  $('[data-action="clear"]', root).addEventListener('click', demo.clear);
  $('[data-action="raw"]', root).addEventListener('click', () => {
    const messages = demo.rawMessages();
    $('#raw-dialog [data-raw]').textContent = messages.length
      ? JSON.stringify(messages, null, 2)
      : 'Nothing sent yet.';
    $('#raw-dialog').showModal();
  });
}

async function main() {
  setupTheme();
  setupTabs();

  const config = await api('/api/config');
  const demos = [];
  const getModel = setupModelPicker(config.models, () => demos.forEach((d) => d.clear()));

  for (const [id, create] of [['direct', createDirect], ['agent', createAgent]]) {
    const root = $(`#${id}`);
    const demo = create(root, { config, getModel });
    setupWorkspace(root, demo);
    demos.push(demo);
  }
}

main();
