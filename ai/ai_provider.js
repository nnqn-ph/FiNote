// Optional External LLM Provider Adapter (Google Gemini via HTTPS fetch)
// Never exposes API keys to frontend/logs; falls back cleanly to local analytics when unavailable.

function getApiKey() {
  const key = process.env.GEMINI_API_KEY || '';
  return key.trim();
}

function isLlmConfigured() {
  return getApiKey().length > 10;
}

function getProviderStatus() {
  const configured = isLlmConfigured();
  return {
    configured,
    llmConfigured: configured,
    provider: configured ? 'gemini' : 'local-analytics',
    model: configured ? (process.env.GEMINI_MODEL || 'gemini-2.5-flash') : 'deterministic-hybrid-v1'
  };
}

async function generateGroundedExplanation({ systemInstruction, prompt, timeoutMs = 4500 }) {
  const apiKey = getApiKey();
  if (!apiKey) {
    return { ok: false, fallback: true, provider: 'local-analytics', reason: 'API key not configured' };
  }

  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemInstruction }]
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }]
          }
        ],
        generationConfig: {
          temperature: 0.25,
          maxOutputTokens: 512
        }
      })
    });

    if (!res.ok) {
      return { ok: false, fallback: true, provider: 'local-analytics', reason: `HTTP ${res.status}` };
    }

    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
    if (!text) {
      return { ok: false, fallback: true, provider: 'local-analytics', reason: 'Empty LLM output' };
    }

    return { ok: true, fallback: false, provider: 'gemini', text };
  } catch (err) {
    return { ok: false, fallback: true, provider: 'local-analytics', reason: err.name === 'AbortError' ? 'Timeout' : 'NetworkError' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  isLlmConfigured,
  getProviderStatus,
  generateGroundedExplanation
};
