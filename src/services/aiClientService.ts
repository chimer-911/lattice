export interface LatticeAiModelOption {
  id: string;
  label: string;
  tier: 'standard' | 'advanced' | 'custom';
}

export const LATTICE_AI_MODELS: LatticeAiModelOption[] = [
  { id: 'auto', label: 'Auto Intelligence (Recommended)', tier: 'standard' },
  { id: 'pollinations/openai-fast', label: 'OpenAI Fast', tier: 'standard' },
  { id: 'pollinations/openai', label: 'OpenAI Standard', tier: 'standard' },
  { id: 'pollinations/deepseek', label: 'DeepSeek Reasoning', tier: 'standard' },
  { id: 'llm7/gemini-4-neon', label: 'Gemini 4 Neon', tier: 'advanced' },
  { id: 'llm7/gemini-3.8-flash', label: 'Gemini 3.8 Flash', tier: 'advanced' },
  { id: 'llm7/claude-opus-5-5', label: 'Claude Opus 5.5', tier: 'advanced' },
  { id: 'llm7/deepseek-v4-pro', label: 'DeepSeek V4 Pro', tier: 'advanced' },
  { id: 'llm7/gpt-6.2-sol', label: 'GPT-6.2 Sol', tier: 'advanced' },
  { id: 'llm7/kimi-k3.1-pro', label: 'Kimi K3.1 Pro', tier: 'advanced' },
  { id: 'llm7/grok-4.7', label: 'Grok 4.7', tier: 'advanced' },
  { id: 'llm7/Qwen3.8-Flash', label: 'Qwen 3.8 Flash', tier: 'advanced' },
  { id: 'gemini/gemini-2.5-flash', label: 'Gemini 2.5 Flash', tier: 'custom' },
  { id: 'groq/llama-3.3-70b-versatile', label: 'Llama 3.3 70B', tier: 'custom' },
];

export interface LatticeAiConfig {
  mode: 'auto' | 'ollama';
  preferredModel: string;
  apiKey: string;
  ollamaUrl: string;
  ollamaModel: string;
}

const STORAGE_KEY = 'lattice_ai_config_v1';

export function loadAiConfig(): LatticeAiConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<LatticeAiConfig>;
      return {
        mode: p.mode === 'ollama' ? 'ollama' : 'auto',
        preferredModel: typeof p.preferredModel === 'string' && p.preferredModel.trim() ? p.preferredModel.trim() : 'auto',
        apiKey: typeof p.apiKey === 'string' ? p.apiKey.trim() : '',
        ollamaUrl: typeof p.ollamaUrl === 'string' && p.ollamaUrl.trim() ? p.ollamaUrl.trim() : 'http://127.0.0.1:11434',
        ollamaModel: typeof p.ollamaModel === 'string' && p.ollamaModel.trim() ? p.ollamaModel.trim() : 'llama3.2',
      };
    }
  } catch {}
  return {
    mode: 'auto',
    preferredModel: 'auto',
    apiKey: '',
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'llama3.2',
  };
}

export function saveAiConfig(patch: Partial<LatticeAiConfig>): LatticeAiConfig {
  const next = { ...loadAiConfig(), ...patch };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

function cleanDisplayModelName(modelId: string): string {
  const found = LATTICE_AI_MODELS.find((m) => m.id === modelId);
  if (found && found.id !== 'auto') return found.label;
  return modelId.replace(/^(pollinations|llm7|gemini|groq)\//i, '').replace(/\s*\(user key\)/i, '');
}

export async function queryLatticeAiBrief(params: {
  prompt: string;
  evidence: unknown[];
  mode?: 'brief' | 'qa';
  model?: string;
  signal?: AbortSignal;
}): Promise<{ providerUsed: string; text: string }> {
  const cfg = loadAiConfig();
  const requestedModel = params.model || cfg.preferredModel || 'auto';

  const sys =
    params.mode === 'qa'
      ? 'You are LATTICE, an authoritative geospatial, market, and intelligence analyst. Answer clearly and directly in concise natural prose with markdown subheadings.'
      : 'You are an expert senior intelligence & quantitative analyst inside LATTICE. Write clear, actionable, human-readable analysis in 3 crisp sections (### Executive Assessment, ### Key Telemetry & Signals, ### Recommended Actions). Never dump raw JSON keys, technical error codes, or developer notes.';

  // 1. Optional Local Ollama execution
  if (cfg.mode === 'ollama') {
    try {
      const baseUrl = cfg.ollamaUrl.replace(/\/+$/, '');
      const r = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: cfg.ollamaModel,
          stream: false,
          messages: [
            { role: 'system', content: sys },
            { role: 'user', content: `${params.prompt}\n\nContext Data:\n${JSON.stringify(params.evidence).slice(0, 6500)}` },
          ],
        }),
        signal: params.signal || AbortSignal.timeout(12000),
      });
      if (r.ok) {
        const j = (await r.json()) as { message?: { content?: string } };
        const txt = j?.message?.content?.trim();
        if (txt) {
          return { providerUsed: `Local ${cfg.ollamaModel}`, text: txt };
        }
      }
    } catch {}
  }

  // 2. Direct browser-side LLM execution (runs from the user's own IP with CORS enabled, avoiding shared server throttling)
  if (!cfg.apiKey && (requestedModel === 'auto' || requestedModel.startsWith('pollinations/'))) {
    const directCandidates = requestedModel.startsWith('pollinations/')
      ? [requestedModel.slice('pollinations/'.length), 'openai-fast']
      : ['openai-fast', 'openai'];

    for (const pm of [...new Set(directCandidates)]) {
      try {
        const r = await fetch('https://text.pollinations.ai/openai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: pm,
            messages: [
              { role: 'system', content: sys },
              { role: 'user', content: `${params.prompt}\n\nContext Data:\n${JSON.stringify(params.evidence).slice(0, 6000)}` },
            ],
            max_tokens: 480,
            temperature: 0.25,
          }),
          signal: params.signal || AbortSignal.timeout(4800),
        });
        if (r.ok) {
          const d = (await r.json()) as { choices?: Array<{ message?: { content?: string } }> };
          let txt = d?.choices?.[0]?.message?.content?.trim() || '';
          txt = txt.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
          if (txt && txt.length > 40) {
            return { providerUsed: cleanDisplayModelName(`pollinations/${pm}`), text: txt };
          }
        }
      } catch {}
    }
  }

  // 3. Server API router (handles configured provider keys or structured natural-prose domain engine)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) {
    headers['X-Provider-Key'] = cfg.apiKey;
  }

  const resp = await fetch('/api/v1/brief', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      prompt: params.prompt,
      evidence: params.evidence,
      mode: params.mode,
      model: requestedModel,
    }),
    signal: params.signal || AbortSignal.timeout(12000),
  });

  const json = (await resp.json()) as {
    providerUsed?: string;
    text?: string;
    reason?: string;
    data?: { providerUsed?: string; text?: string; reason?: string };
  };
  const payload = json.data || json;
  const rawProv = payload.providerUsed || 'LATTICE Intelligence';
  const cleanProv = /lattice-evidence-synthesizer|keyless|unavailable/i.test(rawProv)
    ? 'LATTICE Intelligence'
    : cleanDisplayModelName(rawProv);
  return {
    providerUsed: cleanProv,
    text: payload.text || payload.reason || 'Operational analysis ready.',
  };
}
