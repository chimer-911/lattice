export interface LatticeAiConfig {
  mode: 'auto' | 'ollama';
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
        apiKey: typeof p.apiKey === 'string' ? p.apiKey.trim() : '',
        ollamaUrl: typeof p.ollamaUrl === 'string' && p.ollamaUrl.trim() ? p.ollamaUrl.trim() : 'http://127.0.0.1:11434',
        ollamaModel: typeof p.ollamaModel === 'string' && p.ollamaModel.trim() ? p.ollamaModel.trim() : 'llama3.2',
      };
    }
  } catch {}
  return {
    mode: 'auto',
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

export async function queryLatticeAiBrief(params: {
  prompt: string;
  evidence: unknown[];
  mode?: 'brief' | 'qa';
  signal?: AbortSignal;
}): Promise<{ providerUsed: string; text: string }> {
  const cfg = loadAiConfig();

  // Optional 100% unlimited local Ollama execution directly from the user's browser
  if (cfg.mode === 'ollama') {
    try {
      const baseUrl = cfg.ollamaUrl.replace(/\/+$/, '');
      const sys =
        params.mode === 'qa'
          ? 'You are LATTICE, an authoritative geographic, maritime, infrastructure, and situational intelligence assistant. Answer concisely and accurately using verified world knowledge and the supplied [E-#] telemetry.'
          : 'You are a factual analyst in LATTICE. Summarize the supplied [E-#] evidence concisely in 3 markdown sections (### Observed Signals, ### Cross-Domain Context, ### Limitations) citing [E-#] inline.';
      const r = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: cfg.ollamaModel,
          stream: false,
          messages: [
            { role: 'system', content: sys },
            { role: 'user', content: `${params.prompt}\n\nEvidence:\n${JSON.stringify(params.evidence).slice(0, 6500)}` },
          ],
        }),
        signal: params.signal || AbortSignal.timeout(15000),
      });
      if (r.ok) {
        const j = (await r.json()) as { message?: { content?: string } };
        const txt = j?.message?.content?.trim();
        if (txt) {
          return { providerUsed: `ollama/${cfg.ollamaModel} (local unlimited)`, text: txt };
        }
      }
    } catch {}
  }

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
    }),
    signal: params.signal,
  });

  const json = (await resp.json()) as {
    providerUsed?: string;
    text?: string;
    reason?: string;
    data?: { providerUsed?: string; text?: string; reason?: string };
  };
  const payload = json.data || json;
  return {
    providerUsed: payload.providerUsed || 'lattice-evidence-synthesizer',
    text: payload.text || payload.reason || 'Evidence records processed cleanly.',
  };
}
