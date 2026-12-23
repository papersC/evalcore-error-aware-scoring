// A small client for an AI service that can read pictures (screenshots). It sends the pictures and a text, and
// gives back the answer as text and, if possible, as JSON. The AI service is chosen in the .env file, so it can be changed
// without changing any code:
//
//   AI_PROVIDER   "gemini" (default) or "openai" (any service with the OpenAI request format: OpenAI, Groq, Ollama on this computer)
//   AI_MODEL      the model name (a default exists for "gemini")
//   AI_API_KEY    the key of the service (for "gemini", GEMINI_API_KEY is accepted too)
//   AI_BASE_URL   only for "openai": the address of the service, for example https://api.groq.com/openai/v1
//
// Safety rules of this file:
//   - The key is only sent to the address of the chosen service, in a header, never in the address, so it cannot appear in a log.
//   - Messages never contain the key or text that the service sent. They are fixed, safe texts.
//   - Every call has a time limit, and the answer is read only up to a size limit. The pictures have a size limit too.
//   - Nothing here ever throws. A call gives { ok: true, ... } or { ok: false, reason, message }.
const AI = {
  timeoutMs: 60 * 1000,
  maxBodyChars: 1000 * 1000,
  maxImages: 4,
  maxImageBytes: 4 * 1000 * 1000, // for each picture, before it is encoded
  maxOutputTokens: 8192, // some models use part of this for their own thinking
  maxPromptChars: 20 * 1000,
  retryWaitMs: 2000,
  geminiEndpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
  geminiDefaultModel: 'gemini-3.5-flash-lite',
  openaiDefaultBaseUrl: 'https://api.openai.com/v1',
};

const MESSAGES = {
  'no-key': 'No AI key is set (AI_API_KEY in the .env file), so the AI check was not done.',
  'bad-config': 'The AI settings in the .env file are not valid (AI_PROVIDER, AI_MODEL or AI_BASE_URL).',
  'bad-input': 'The AI check was given nothing to look at.',
  'key-refused': 'The AI service refused the key. Check AI_API_KEY and that the service is enabled for it.',
  limit: 'The AI service refused the request because its limit was reached. Try again later.',
  blocked: 'The AI service refused to answer for safety reasons.',
  timeout: 'The AI service did not answer in time.',
  'bad-answer': 'The AI service gave an answer that cannot be used.',
  error: 'The AI service could not be reached.',
};

const PROVIDERS = ['gemini', 'openai'];
const MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MODEL_NAME = /^[A-Za-z0-9._:\-/]{1,100}$/;
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

const failure = (reason, extra = {}) => ({ ok: false, reason, message: MESSAGES[reason], ...extra });

// The settings that are used. options.* win over the .env file. Returns { provider, model, apiKey, baseUrl } or { error }.
function settingsFrom(options = {}) {
  const env = options.env || process.env;
  const provider = String(options.provider !== undefined ? options.provider : env.AI_PROVIDER || 'gemini').trim().toLowerCase();
  if (!PROVIDERS.includes(provider)) return { error: 'bad-config' };
  const fallbackModel = provider === 'gemini' ? AI.geminiDefaultModel : '';
  const model = String(options.model !== undefined ? options.model : env.AI_MODEL || fallbackModel).trim();
  if (!MODEL_NAME.test(model)) return { error: 'bad-config' };

  let apiKey = options.apiKey !== undefined ? options.apiKey : env.AI_API_KEY || (provider === 'gemini' ? env.GEMINI_API_KEY : '') || '';
  apiKey = String(apiKey).trim();

  let baseUrl = null;
  if (provider === 'openai') {
    let url;
    try {
      url = new URL(String(options.baseUrl !== undefined ? options.baseUrl : env.AI_BASE_URL || AI.openaiDefaultBaseUrl).trim());
    } catch (err) {
      return { error: 'bad-config' };
    }
    const local = LOCAL_HOSTS.includes(url.hostname);
    // The key goes over a safe connection. Plain http is only for a service on this computer (for example Ollama).
    if (url.username || url.password || url.search || url.hash) return { error: 'bad-config' };
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return { error: 'bad-config' };
    baseUrl = url.href.replace(/\/+$/, '');
    // A service on this computer may work without a key. Every other service needs one.
    if (!apiKey && !local) return { error: 'no-key' };
  } else if (!apiKey) {
    return { error: 'no-key' };
  }
  return { provider, model, apiKey, baseUrl };
}

// Checks the input. images: [{ label, mimeType, data (base64 text) }]. Returns the clean list or null.
function cleanImages(images, maxImages, maxImageBytes) {
  if (!Array.isArray(images) || images.length === 0 || images.length > maxImages) return null;
  const clean = [];
  for (const image of images) {
    if (!image || typeof image !== 'object' || !MIME_TYPES.includes(image.mimeType)) return null;
    if (typeof image.data !== 'string' || image.data.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) return null;
    if (image.data.length > Math.ceil((maxImageBytes * 4) / 3) + 4) return null;
    clean.push({ mimeType: image.mimeType, data: image.data });
  }
  return clean;
}

// The request for each kind of service: { url, headers, body }.
function buildRequest(settings, prompt, images, limits) {
  if (settings.provider === 'gemini') {
    return {
      url: `${limits.geminiEndpoint}/${encodeURIComponent(settings.model)}:generateContent`,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-goog-api-key': settings.apiKey },
      body: {
        contents: [{ role: 'user', parts: [{ text: prompt }, ...images.map((image) => ({ inline_data: { mime_type: image.mimeType, data: image.data } }))] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: limits.maxOutputTokens },
      },
    };
  }
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
  return {
    url: `${settings.baseUrl}/chat/completions`,
    headers,
    body: {
      model: settings.model,
      temperature: 0,
      max_tokens: limits.maxOutputTokens,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, ...images.map((image) => ({ type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.data}` } }))] }],
    },
  };
}

// The text and the usage from the answer of a service. Returns { text, usage } or { blocked: true } or null.
function readAnswer(settings, body) {
  if (!body || typeof body !== 'object') return null;
  if (settings.provider === 'gemini') {
    if (body.promptFeedback && body.promptFeedback.blockReason) return { blocked: true };
    const candidate = Array.isArray(body.candidates) ? body.candidates[0] : null;
    if (!candidate) return null;
    if (candidate.finishReason === 'SAFETY' || candidate.finishReason === 'PROHIBITED_CONTENT' || candidate.finishReason === 'RECITATION') return { blocked: true };
    const parts = candidate.content && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
    const text = parts.filter((part) => part && typeof part.text === 'string' && !part.thought).map((part) => part.text).join('');
    const usage = body.usageMetadata || {};
    return { text, usage: { inputTokens: Number(usage.promptTokenCount) || null, outputTokens: Number(usage.candidatesTokenCount) || null } };
  }
  const choice = Array.isArray(body.choices) ? body.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : null;
  const usage = body.usage || {};
  return { text: typeof content === 'string' ? content : '', usage: { inputTokens: Number(usage.prompt_tokens) || null, outputTokens: Number(usage.completion_tokens) || null } };
}

// The JSON inside the text of the AI. The AI sometimes wraps it in a code fence. Returns the object or null.
function parseJson(text) {
  if (typeof text !== 'string') return null;
  let clean = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(clean);
  if (fence) clean = fence[1];
  try {
    const value = JSON.parse(clean);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (err) {
    return null;
  }
}

const sleepReal = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One request to the service. Returns { status, body } or { reason }.
async function send(request, { fetchFn, timeoutMs, maxBodyChars }) {
  let response;
  let text;
  try {
    response = await fetchFn(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(request.body), signal: AbortSignal.timeout(timeoutMs) });
    text = await response.text();
  } catch (err) {
    return { reason: err && (err.name === 'TimeoutError' || err.name === 'AbortError') ? 'timeout' : 'error' };
  }
  let body = null;
  try {
    body = text.length <= maxBodyChars ? JSON.parse(text) : null;
  } catch (err) {
    body = null;
  }
  return { status: response.status, ok: response.ok, body };
}

// Asks the AI to look at the pictures and answer the prompt.
//   options.prompt   the text (the rubric and the question)
//   options.images   [{ label, mimeType, data }] (base64)
//   options.provider / model / apiKey / baseUrl / env   replace the settings of the .env file
//   options.fetchFn / sleep / timeoutMs / limits        replacements, only for the tests
// Returns { ok: true, text, json (the parsed JSON or null), provider, model, usage } or { ok: false, reason, message }.
async function askWithImages(options = {}) {
  try {
    const limits = { ...AI, ...(options.limits || {}) };
    const settings = settingsFrom(options);
    if (settings.error) return failure(settings.error);
    const prompt = typeof options.prompt === 'string' ? options.prompt : '';
    const images = options.textOnly === true ? [] : cleanImages(options.images, limits.maxImages, limits.maxImageBytes);
    if (!prompt || prompt.length > limits.maxPromptChars || !images) return failure('bad-input');

    const request = buildRequest(settings, prompt, images, limits);
    const sendOptions = { fetchFn: options.fetchFn || globalThis.fetch, timeoutMs: options.timeoutMs || limits.timeoutMs, maxBodyChars: limits.maxBodyChars };
    const sleep = options.sleep || sleepReal;

    // One more try after a short wait, when the service is busy (429) or has a temporary problem (500 and 503).
    let answer = await send(request, sendOptions);
    if (answer.reason === undefined && [429, 500, 503].includes(answer.status)) {
      await sleep(limits.retryWaitMs);
      answer = await send(request, sendOptions);
    }
    if (answer.reason) return failure(answer.reason);

    if (answer.status === 401 || answer.status === 403) return failure('key-refused');
    if (answer.status === 429) return failure('limit');
    if (answer.status === 400) {
      // A key that is not valid is answered with 400 by some services. Any other 400 is a problem of the request.
      const details = JSON.stringify((answer.body && answer.body.error) || {});
      return failure(/api[_ ]?key|authentication|unauthorized/i.test(details) ? 'key-refused' : 'error');
    }
    if (!answer.ok) return failure('error');

    const read = readAnswer(settings, answer.body);
    if (!read) return failure('bad-answer');
    if (read.blocked) return failure('blocked');
    if (!read.text || !read.text.trim()) return failure('bad-answer');
    return { ok: true, text: read.text, json: parseJson(read.text), provider: settings.provider, model: settings.model, usage: read.usage };
  } catch (err) {
    return failure('error');
  }
}

// A question with text only (no pictures), for example the text of a privacy policy. The prompt limit is the same as for pictures,
// unless limits.maxPromptChars is given.
function askText(options = {}) {
  return askWithImages({ ...options, textOnly: true });
}

module.exports = { askWithImages, askText, settingsFrom, parseJson, cleanImages, buildRequest, AI, MESSAGES, PROVIDERS };
