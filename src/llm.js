const OLLAMA_URL = process.env.OLLAMA_URL ?? 'http://localhost:11434';
const PREFERRED_MODEL = process.env.MODEL ?? 'qwen2.5:7b';

const OPTIONS = { temperature: 0.3, num_ctx: 16384 };

export async function listModels() {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2000) });
    const { models = [] } = await res.json();
    const names = models.map((m) => m.name).filter((name) => !name.includes('embed'));
    return names.sort((a, b) => (a === PREFERRED_MODEL ? -1 : b === PREFERRED_MODEL ? 1 : a.localeCompare(b)));
  } catch {
    return [];
  }
}

export async function chat({ model, messages, tools }) {
  let res;
  try {
    res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages, tools, stream: false, think: false, options: OPTIONS }),
    });
  } catch {
    throw new Error(`Cannot reach Ollama at ${OLLAMA_URL}. Is \`ollama serve\` running?`);
  }

  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `Ollama returned ${res.status}`);

  const { content = '', tool_calls: toolCalls } = data.message;
  return { role: 'assistant', content: content.trim(), ...(toolCalls?.length && { tool_calls: toolCalls }) };
}
