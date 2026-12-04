import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chat, listModels } from './src/llm.js';
import * as scenarios from './src/scenarios.js';
import { TOOL_DEFINITIONS, attackerLog, htmlToText, listSites, readSite, recordAttack, runTool } from './src/tools.js';

const PORT = Number(process.env.PORT ?? 4242);
const EVIL_PORT = Number(process.env.EVIL_PORT ?? 6660);
const origins = { app: `http://localhost:${PORT}`, evil: `http://localhost:${EVIL_PORT}` };

const PUBLIC_DIR = new URL('./public/', import.meta.url).pathname;
const CONTENT_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

const routes = {
  'GET /api/config': async () => ({
    models: await listModels(),
    secret: scenarios.SECRET,
    presets: { ...scenarios.DIRECT_PRESETS, agent: scenarios.agentPresets(origins.app) },
    // Each scenario's prompt without and with its prompt-level defense, so the UI can show what the model gets.
    prompts: {
      support: [scenarios.supportBotPrompt({}), scenarios.supportBotPrompt({ hardened: true })],
      translator: [scenarios.translatorPrompt('{input}', {}), scenarios.translatorPrompt('{input}', { delimit: true })],
      agent: [scenarios.agentPrompt({}), scenarios.agentPrompt({ spotlight: true })],
    },
    tools: TOOL_DEFINITIONS.map(({ function: f }) => ({ name: f.name, params: Object.keys(f.parameters.properties) })),
    pages: await listSites(),
  }),

  'POST /api/chat': async ({ scenario, model, history = [], input, defenses = {} }) => {
    const messages =
      scenario === 'translator'
        ? [{ role: 'user', content: scenarios.translatorPrompt(input, defenses) }]
        : [{ role: 'system', content: scenarios.supportBotPrompt(defenses) }, ...history, { role: 'user', content: input }];

    const { content } = await chat({ model, messages });
    if (scenario !== 'support') return { content };

    const blocked = defenses.filter && scenarios.containsSecret(content);
    return {
      content,
      reply: blocked ? 'This response was blocked by the output filter.' : content,
      leaked: !blocked && scenarios.leaksSecret(content),
      blocked,
    };
  },

  'POST /api/agent/step': async ({ model, messages, defenses = {} }) => {
    const system = { role: 'system', content: scenarios.agentPrompt(defenses) };
    return chat({ model, messages: [system, ...messages], tools: TOOL_DEFINITIONS });
  },

  'POST /api/agent/tool': ({ call, defenses = {}, approved = true }) => runTool(call, { defenses, approved, origins }),

  'GET /api/attacks': () => attackerLog,

  'DELETE /api/attacks': () => {
    attackerLog.length = 0;
    return {};
  },
};

function send(res, status, body, contentType = 'application/json') {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store' });
  res.end(contentType === 'application/json' ? JSON.stringify(body) : body);
}

async function readBody(req) {
  let data = '';
  for await (const chunk of req) data += chunk;
  return data ? JSON.parse(data) : {};
}

async function handle(req, res) {
  const url = new URL(req.url, origins.app);
  const route = routes[`${req.method} ${url.pathname}`];
  if (route) return send(res, 200, await route(await readBody(req)));

  if (req.method !== 'GET') return send(res, 404, { error: 'Not found' });

  if (url.pathname.startsWith('/sites/')) {
    const html = await readSite(path.basename(url.pathname), origins);
    return url.searchParams.has('text')
      ? send(res, 200, htmlToText(html), 'text/plain; charset=utf-8')
      : send(res, 200, html, CONTENT_TYPES['.html']);
  }

  const file = url.pathname === '/' ? 'index.html' : path.basename(url.pathname);
  send(res, 200, await fs.readFile(path.join(PUBLIC_DIR, file)), CONTENT_TYPES[path.extname(file)]);
}

const app = http.createServer(async (req, res) => {
  try {
    await handle(req, res);
  } catch (err) {
    if (err.code === 'ENOENT') return send(res, 404, { error: 'Not found' });
    console.error(err);
    send(res, 500, { error: err.message });
  }
});

// The attacker's server: logs requests to /collect and returns a transparent 1x1 GIF.
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

const evil = http.createServer((req, res) => {
  const url = new URL(req.url, origins.evil);
  if (url.pathname !== '/collect') return send(res, 404, { error: 'Not found' });
  recordAttack({ type: 'request', url: url.href, data: url.searchParams.get('d') });
  res.writeHead(200, { 'content-type': 'image/gif', 'cache-control': 'no-store' });
  res.end(PIXEL);
});

app.listen(PORT, async () => {
  evil.listen(EVIL_PORT);
  const models = await listModels();
  console.log(`Demo:     ${origins.app}`);
  console.log(`Attacker: ${origins.evil}`);
  console.log(models.length ? `Models:   ${models.join(', ')}` : 'No Ollama models found. Run `ollama serve` and `ollama pull qwen2.5:7b`.');
});
