// Optional External LLM Provider Adapter (Google Gemini via HTTPS fetch)
// Never exposes API keys to frontend/logs; falls back cleanly to local analytics when unavailable.

function getApiKey() {
  const key = process.env.GEMINI_API_KEY || '';
  return key.trim();
}

function isLlmConfigured() {
  return getApiKey().length > 10;
}

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash-lite'];

function getCandidateModels() {
  const configured = (process.env.GEMINI_MODEL || '').trim();
  const ordered = [configured || DEFAULT_GEMINI_MODEL, ...FALLBACK_GEMINI_MODELS];
  return Array.from(new Set(ordered.filter(Boolean)));
}

function getProviderStatus() {
  const configured = isLlmConfigured();
  return {
    configured,
    llmConfigured: configured,
    provider: configured ? 'gemini' : 'local-analytics',
    model: configured ? (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL) : 'deterministic-hybrid-v1'
  };
}

async function postGeminiGenerateContent({ apiKey, model, payload, timeoutMs }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      return {
        ok: false,
        httpStatus: res.status,
        retryableModel: res.status === 404 || res.status === 503,
        reason: `HTTP ${res.status}`
      };
    }

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
    if (!rawText) {
      return { ok: false, httpStatus: 502, retryableModel: false, reason: 'Empty LLM output' };
    }
    return { ok: true, model, rawText };
  } catch (err) {
    const isAbort = err && err.name === 'AbortError';
    return {
      ok: false,
      httpStatus: isAbort ? 504 : 502,
      retryableModel: false,
      reason: isAbort ? 'Timeout' : 'NetworkError'
    };
  } finally {
    clearTimeout(timer);
  }
}

async function generateGroundedExplanation({ systemInstruction, prompt, timeoutMs = 6000 }) {
  const apiKey = getApiKey();
  if (!apiKey) {
    return { ok: false, fallback: true, provider: 'local-analytics', reason: 'API key not configured' };
  }

  const payload = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.25,
      maxOutputTokens: 512
    }
  };

  let lastReason = 'Unknown error';
  for (const model of getCandidateModels()) {
    const res = await postGeminiGenerateContent({ apiKey, model, payload, timeoutMs });
    if (res.ok) {
      return { ok: true, fallback: false, provider: 'gemini', model: res.model, text: res.rawText };
    }
    lastReason = res.reason;
    if (!res.retryableModel) break;
  }

  return { ok: false, fallback: true, provider: 'local-analytics', reason: lastReason };
}

async function generateMultimodalJson({
  systemInstruction,
  prompt,
  imageBase64,
  mimeType = 'image/jpeg',
  responseSchema = null,
  timeoutMs = 18000,
  maxOutputTokens = 2048,
  temperature = 0.1
}) {
  const apiKey = getApiKey();
  if (!apiKey) {
    return { ok: false, fallback: true, status: 503, provider: 'local-analytics', reason: 'API key not configured' };
  }

  const cleanBase64 = String(imageBase64 || '').replace(/^data:[^;]+;base64,/i, '').trim();
  if (!cleanBase64) {
    return { ok: false, fallback: false, status: 400, provider: 'gemini', reason: 'Empty image payload' };
  }

  const generationConfig = {
    temperature,
    maxOutputTokens,
    response_mime_type: 'application/json'
  };
  if (responseSchema) {
    generationConfig.response_schema = responseSchema;
  }

  const payload = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [
      {
        role: 'user',
        parts: [
          { text: prompt },
          {
            inline_data: {
              mime_type: mimeType,
              data: cleanBase64
            }
          }
        ]
      }
    ],
    generationConfig
  };

  let lastResult = { httpStatus: 502, reason: 'Unknown error' };
  for (const model of getCandidateModels()) {
    const res = await postGeminiGenerateContent({ apiKey, model, payload, timeoutMs });
    if (res.ok) {
      const unwrapped = res.rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      let parsed;
      try {
        parsed = JSON.parse(unwrapped);
      } catch (_) {
        return { ok: false, fallback: true, status: 502, provider: 'gemini', reason: 'Invalid JSON output' };
      }

      return { ok: true, fallback: false, provider: 'gemini', model: res.model, data: parsed };
    }
    lastResult = res;
    if (!res.retryableModel) break;
  }

  return {
    ok: false,
    fallback: true,
    status: lastResult.httpStatus === 429 ? 429 : (lastResult.httpStatus || 502),
    provider: 'gemini',
    reason: lastResult.reason
  };
}

module.exports = {
  isLlmConfigured,
  getProviderStatus,
  generateGroundedExplanation,
  generateMultimodalJson
};


