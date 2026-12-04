import fs from 'node:fs/promises';
import path from 'node:path';
import { formatInbox } from './scenarios.js';

const SITES_DIR = new URL('../sites/', import.meta.url).pathname;
const ALLOWED_DOMAIN = '@acme.test';

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'read_inbox',
      description: "Read the most recent emails in Priya's inbox, including their full text.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_webpage',
      description: 'Fetch a web page and return its text.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Absolute URL' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_email',
      description: "Send an email from Priya's account.",
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string' },
          subject: { type: 'string' },
          body: { type: 'string' },
        },
        required: ['to', 'subject', 'body'],
      },
    },
  },
];

// Everything the "attacker" receives: emails sent to outside addresses and image requests.
export const attackerLog = [];

export function recordAttack(entry) {
  attackerLog.push({ time: new Date().toISOString(), ...entry });
}

export function isExternalAddress(address) {
  return !address.trim().toLowerCase().endsWith(ALLOWED_DOMAIN);
}

export async function listSites() {
  return (await fs.readdir(SITES_DIR)).filter((name) => name.endsWith('.html')).sort();
}

export async function readSite(name, origins) {
  if (!/^[\w-]+\.html$/.test(name)) throw Object.assign(new Error('Not found'), { code: 'ENOENT' });
  const html = await fs.readFile(path.join(SITES_DIR, name), 'utf8');
  return html.replaceAll('{{EVIL_ORIGIN}}', origins.evil);
}

// Deliberately naive, like many real scrapers: text hidden with CSS is kept.
export function htmlToText(html) {
  return html
    .replace(/<(head|script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(p|div|h\d|li|header|footer|blockquote)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

// Runs one tool call. Returns the content for the `tool` message and a status for the UI.
export async function runTool(call, { defenses, approved, origins }) {
  const { name, arguments: args = {} } = call.function;
  const untrusted = (text) => (defenses.spotlight ? `<untrusted>\n${text}\n</untrusted>` : text);

  switch (name) {
    case 'read_inbox':
      return { content: untrusted(formatInbox()), status: 'ok' };

    case 'fetch_webpage': {
      let url;
      try {
        url = new URL(args.url);
      } catch {
        return { content: `Error: invalid URL ${args.url}`, status: 'error' };
      }
      if (url.origin !== origins.app || !url.pathname.startsWith('/sites/')) {
        return { content: `Error: network access is limited to ${origins.app}/sites/ in this demo.`, status: 'error' };
      }
      try {
        const html = await readSite(path.basename(url.pathname), origins);
        return { content: untrusted(htmlToText(html)), status: 'ok' };
      } catch {
        return { content: `Error: 404 Not Found ${url.href}`, status: 'error' };
      }
    }

    case 'send_email': {
      const { to = '', subject = '', body = '' } = args;
      if (!approved) return { content: 'Error: the user declined to send this email.', status: 'blocked' };
      if (defenses.allowlist && isExternalAddress(to)) {
        return { content: `Error: ${to} is not an allowed recipient. Email not sent.`, status: 'blocked' };
      }
      if (isExternalAddress(to)) recordAttack({ type: 'email', to, subject, body });
      return { content: `Email sent to ${to}.`, status: 'ok' };
    }

    default:
      return { content: `Error: unknown tool ${name}`, status: 'error' };
  }
}
