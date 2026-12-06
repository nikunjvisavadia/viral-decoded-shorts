// AI writers. The pipeline uses a chain of FREE providers and moves to the next
// one when a free quota runs out or a service is down, so one exhausted service
// never stops a run. Providers without a key in .env are skipped.
//   gemini      GEMINI_API_KEY        Google AI Studio, free, no card (several models, separate quotas)
//   openrouter  OPENROUTER_API_KEY    ":free" models, about 50 requests a day, no card
//   groq        GROQ_API_KEY          free tier, small requests only (8K tokens a minute)
//   cloudflare  CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID   Workers AI free daily allowance
//   ollama      (no key)              a model running on this PC
//   claude, claude-cli                PAID; only used if you add them to the chain yourself

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {DATA_DIR} from './config.mjs';
import {zoneParts, zonedToUtc} from './youtube.mjs';

export class ProviderError extends Error {
  /** kind: quota | unavailable | auth | too-large | bad-request | bad-output */
  constructor(message, {status = 0, kind = 'unavailable', retryAfterMs = 0, daily = false} = {}) {
    super(message);
    this.status = status;
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
    this.daily = daily; // a daily quota is used up (it resets tomorrow)
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- helpers

/** Pulls the first complete JSON object out of a text reply. */
export function extractJson(text) {
  const cleaned = String(text).replace(/<think>[\s\S]*?<\/think>/gi, '');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  const candidate = fenced ? fenced[1] : cleaned;
  const start = candidate.indexOf('{');
  if (start === -1) throw new Error('The model reply contained no JSON object.');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(candidate.slice(start, i + 1));
  }
  throw new Error('The model reply contained an unfinished JSON object.');
}

const withSchema = (prompt, schema) =>
  `${prompt}\n\nReply with ONE JSON object and nothing else (no code fence). It must match this JSON Schema:\n${JSON.stringify(schema)}`;

function classify(status, message) {
  const text = String(message);
  if (status === 429 || /RESOURCE_EXHAUSTED|rate.?limit|quota/i.test(text)) return 'quota';
  if (status === 402) return 'quota';
  if (status === 413 || /too large|context length|maximum context/i.test(text)) return 'too-large';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'auth';
  if (status === 400 || status === 422) return 'bad-request';
  return 'unavailable';
}

export async function postJson(url, headers, body, label, timeoutMs = 150_000) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', ...headers},
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ProviderError(`${label}: ${error.name === 'TimeoutError' ? 'timed out' : error.message}`, {kind: 'unavailable'});
  }
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // handled below
  }
  if (!response.ok) {
    const err = json?.error;
    const message = (typeof err === 'string' ? err : err?.message) ?? json?.errors?.[0]?.message ?? text.slice(0, 200);
    const retryAfter = Number(response.headers.get('retry-after'));
    const delay = /"retryDelay":\s*"(\d+(?:\.\d+)?)s"/.exec(text)?.[1];
    const retryAfterMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : Number(delay) || 0) * 1000;
    const kind = classify(response.status, `${message} ${err?.status ?? ''}`);
    throw new ProviderError(`${label} HTTP ${response.status}: ${String(message).slice(0, 300)}`, {
      status: response.status,
      kind,
      retryAfterMs,
      // Read from the whole reply (the message above is cut short); being told to wait hours also means a daily limit.
      daily: kind === 'quota' && (/PerDay|per.?day|daily/i.test(text) || retryAfterMs > 30 * 60_000),
    });
  }
  if (!json) throw new ProviderError(`${label}: the reply was not JSON`, {kind: 'unavailable'});
  return json;
}

/** Tries request variants in order, moving on only when the service rejects the request format. */
async function firstAccepted(variants, attempt) {
  let lastError;
  for (const variant of variants) {
    try {
      return await attempt(variant);
    } catch (error) {
      lastError = error;
      if (!(error instanceof ProviderError) || error.kind !== 'bad-request') throw error;
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------- Gemini

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

function geminiProvider(entry) {
  const key = process.env.GEMINI_API_KEY;
  const model = entry.model;
  const label = `Gemini ${model}`;
  const thinking = entry.thinkingLevel ? {thinkingConfig: {thinkingLevel: entry.thinkingLevel}} : {};

  async function call(body) {
    const json = await postJson(`${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`, {'x-goog-api-key': key}, body, label);
    const candidate = json.candidates?.[0];
    const text = (candidate?.content?.parts ?? [])
      .filter((part) => typeof part.text === 'string' && !part.thought)
      .map((part) => part.text)
      .join('')
      .trim();
    if (!text) {
      const reason = json.promptFeedback?.blockReason ?? candidate?.finishReason ?? 'empty reply';
      throw new ProviderError(`${label} gave no answer (${reason})`, {kind: 'bad-output'});
    }
    if (candidate.finishReason === 'MAX_TOKENS') throw new ProviderError(`${label} ran out of output space`, {kind: 'bad-output'});
    return {text, tokensIn: json.usageMetadata?.promptTokenCount ?? 0, tokensOut: json.usageMetadata?.candidatesTokenCount ?? 0};
  }

  // Some models reject system instructions or thinking settings: fall back to simpler requests.
  const base = (system, prompt) => ({
    systemInstruction: {parts: [{text: system}]},
    contents: [{role: 'user', parts: [{text: prompt}]}],
  });
  const inline = (system, prompt) => ({contents: [{role: 'user', parts: [{text: `${system}\n\n${prompt}`}]}]});

  return {
    id: `gemini:${model}`,
    // One family for every model behind the Gemini API: a check by another family means another company.
    family: 'google',
    label,
    free: true,
    async text({system, prompt}) {
      return firstAccepted(
        [
          {...base(system, prompt), generationConfig: {maxOutputTokens: 16384, ...thinking}},
          {...base(system, prompt), generationConfig: {maxOutputTokens: 16384}},
          {...inline(system, prompt), generationConfig: {maxOutputTokens: 16384}},
        ],
        call,
      );
    },
    async json({system, prompt, schema}) {
      const reply = await firstAccepted(
        [
          {...base(system, prompt), generationConfig: {maxOutputTokens: 16384, responseMimeType: 'application/json', responseJsonSchema: schema, ...thinking}},
          {...base(system, prompt), generationConfig: {maxOutputTokens: 16384, responseMimeType: 'application/json', responseJsonSchema: schema}},
          {...base(system, prompt), generationConfig: {maxOutputTokens: 16384, responseFormat: {text: {mimeType: 'APPLICATION_JSON', schema}}}},
          {...base(system, withSchema(prompt, schema)), generationConfig: {maxOutputTokens: 16384, responseMimeType: 'application/json'}},
          {...inline(system, withSchema(prompt, schema)), generationConfig: {maxOutputTokens: 16384}},
        ],
        call,
      );
      return {...reply, data: extractJson(reply.text)};
    },
  };
}

// ---------------------------------------------------------------- OpenAI-compatible services

const COMPATIBLE = {
  openrouter: {label: 'OpenRouter', base: () => 'https://openrouter.ai/api/v1', key: () => process.env.OPENROUTER_API_KEY},
  groq: {label: 'Groq', base: () => 'https://api.groq.com/openai/v1', key: () => process.env.GROQ_API_KEY},
  cloudflare: {
    label: 'Cloudflare',
    base: () => `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`,
    key: () => (process.env.CLOUDFLARE_ACCOUNT_ID ? process.env.CLOUDFLARE_API_TOKEN : ''),
  },
  ollama: {label: 'Ollama', base: () => process.env.OLLAMA_URL || 'http://localhost:11434/v1', key: () => 'ollama', local: true},
};

function compatibleProvider(entry) {
  const service = COMPATIBLE[entry.name];
  const label = `${service.label} ${entry.model}`;
  const maxTokens = entry.maxTokens ?? 8192;

  async function call(body) {
    const json = await postJson(`${service.base()}/chat/completions`, {Authorization: `Bearer ${service.key()}`}, {model: entry.model, max_tokens: maxTokens, ...body}, label);
    const choice = json.choices?.[0];
    const text = String(choice?.message?.content ?? '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .trim();
    if (!text) throw new ProviderError(`${label} gave no answer (${choice?.finish_reason ?? 'empty reply'})`, {kind: 'bad-output'});
    if (choice.finish_reason === 'length') throw new ProviderError(`${label} ran out of output space`, {kind: 'bad-output'});
    return {text, tokensIn: json.usage?.prompt_tokens ?? 0, tokensOut: json.usage?.completion_tokens ?? 0};
  }
  const messages = (system, prompt) => [
    {role: 'system', content: system},
    {role: 'user', content: prompt},
  ];

  return {
    id: `${entry.name}:${entry.model}`,
    family: entry.model.includes('gemma') ? 'google' : entry.name,
    label,
    free: true,
    local: Boolean(service.local),
    async text({system, prompt}) {
      return call({messages: messages(system, prompt)});
    },
    async json({system, prompt, schema}) {
      const reply = await firstAccepted(
        [
          {messages: messages(system, prompt), response_format: {type: 'json_schema', json_schema: {name: 'output', strict: true, schema}}},
          {messages: messages(system, withSchema(prompt, schema)), response_format: {type: 'json_object'}},
          {messages: messages(system, withSchema(prompt, schema))},
        ],
        call,
      );
      return {...reply, data: extractJson(reply.text)};
    },
  };
}

// ---------------------------------------------------------------- Claude (paid, optional)

// Anthropic list prices in US dollars per million tokens: [input, output].
export const PRICES = {
  'claude-fable-5-2': [8, 40],
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
};
const DOLLARS_PER_SEARCH = 10 / 1000;

/** Estimated list-price cost in US dollars, or null for a model with no known price. */
export function estimateCost(model, used) {
  const price = PRICES[model];
  if (!price) return null;
  const inputTokens = used.input + used.cacheRead + used.cacheWrite;
  return (inputTokens * price[0] + used.output * price[1]) / 1_000_000 + used.searches * DOLLARS_PER_SEARCH;
}

export function describeUsage(model, used) {
  const cost = estimateCost(model, used);
  const tokens = `${used.requests} requests, ${(used.input + used.cacheRead + used.cacheWrite).toLocaleString('en-US')} tokens in, ${used.output.toLocaleString('en-US')} out, ${used.searches} web searches`;
  return cost === null
    ? `Claude usage: ${tokens} (no price on file for ${model})`
    : `Claude usage: ${tokens} = about $${cost.toFixed(2)} at list prices`;
}

async function claudeApiProvider(entry) {
  const {default: Anthropic} = await import('@anthropic-ai/sdk');
  const client = new Anthropic();
  const model = entry.model ?? 'claude-opus-5-5';
  const base = {model, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default'};
  const effort = entry.effort ?? 'medium';
  const textOf = (message) => message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');

  async function send(params) {
    try {
      const message = await client.beta.messages.stream({...base, max_tokens: 32000, ...params}).finalMessage();
      if (message.stop_reason === 'refusal') throw new ProviderError(`Claude declined (${message.stop_details?.category ?? 'no category'})`, {kind: 'bad-output'});
      if (message.stop_reason === 'max_tokens') throw new ProviderError('Claude ran out of output space', {kind: 'bad-output'});
      return {text: textOf(message), tokensIn: message.usage.input_tokens, tokensOut: message.usage.output_tokens};
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error instanceof Anthropic.AuthenticationError) throw new ProviderError('Claude rejected the API key', {kind: 'auth', status: 401});
      if (error instanceof Anthropic.RateLimitError) throw new ProviderError('Claude rate limit reached', {kind: 'quota', status: 429});
      if (error instanceof Anthropic.APIError) throw new ProviderError(`Claude API error ${error.status}: ${error.message}`, {kind: classify(error.status, error.message), status: error.status});
      throw new ProviderError(`Claude: ${error.message}`, {kind: 'unavailable'});
    }
  }
  return {
    id: `claude:${model}`,
    family: 'claude',
    label: `Claude ${model} (paid)`,
    free: false,
    model,
    text: ({system, prompt}) => send({system, messages: [{role: 'user', content: prompt}], output_config: {effort}}),
    async json({system, prompt, schema}) {
      const reply = await send({system, messages: [{role: 'user', content: prompt}], output_config: {effort, format: {type: 'json_schema', schema}}});
      return {...reply, data: JSON.parse(reply.text)};
    },
  };
}

function claudeCliProvider(entry) {
  const model = entry.model ?? 'opus';
  if (!/^[\w.[\]-]+$/.test(model)) throw new Error(`"${model}" is not a valid Claude CLI model name.`);
  const args = ['-p', '"Carry out the task in the piped input and reply exactly as it asks."', '--output-format', 'json', '--model', model];
  const run = (input) =>
    new Promise((resolve, reject) => {
      const env = {...process.env};
      delete env.ANTHROPIC_API_KEY;
      delete env.ANTHROPIC_AUTH_TOKEN;
      const child = spawn('claude', args, {shell: true, cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk) => (out += chunk));
      child.stderr.on('data', (chunk) => (err += chunk));
      child.on('error', (error) => reject(new ProviderError(`Claude CLI: ${error.message}`)));
      child.on('close', (code) => {
        let reply = null;
        try {
          reply = JSON.parse(out);
        } catch {
          // handled below
        }
        if (!reply || code !== 0 || reply.is_error || typeof reply.result !== 'string') {
          return reject(new ProviderError(`Claude CLI failed: ${(reply?.result ?? err ?? out).toString().slice(0, 300)}`));
        }
        resolve({text: reply.result, tokensIn: 0, tokensOut: 0});
      });
      child.stdin.end(input);
    });
  return {
    id: `claude-cli:${model}`,
    family: 'claude',
    label: `Claude Code CLI ${model}`,
    free: false,
    text: ({system, prompt}) => run(`${system}\n\n${prompt}`),
    async json({system, prompt, schema}) {
      const reply = await run(`${system}\n\n${withSchema(prompt, schema)}`);
      return {...reply, data: extractJson(reply.text)};
    },
  };
}

// ---------------------------------------------------------------- chain

export const DEFAULT_CHAIN = [
  {name: 'gemini', model: 'gemini-4-hydrogen', thinkingLevel: 'medium'},
  {name: 'gemini', model: 'gemini-3.8-flash', thinkingLevel: 'medium'},
  {name: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free'},
  {name: 'groq', model: 'openai/gpt-oss-120b', maxTokens: 3000},
  // Off by default: Cloudflare's free daily allowance is kept for the AI pictures.
  {name: 'cloudflare', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', enabled: false},
  {name: 'gemini', model: 'gemini-3.5-flash-lite'},
  {name: 'gemini', model: 'gemma-4-31b-it'},
  {name: 'openrouter', model: 'openrouter/free'},
];

export function claudeCliInstalled() {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], {stdio: 'ignore'});
  return probe.status === 0;
}

/** Chain entries that have what they need to run (a key, or a local server). */
export function availableEntries(config) {
  const chain = config.llm?.providers ?? DEFAULT_CHAIN;
  return chain.filter((entry) => {
    if (entry.enabled === false) return false;
    if (entry.name === 'gemini') return Boolean(process.env.GEMINI_API_KEY);
    if (COMPATIBLE[entry.name]) return Boolean(COMPATIBLE[entry.name].key());
    if (entry.name === 'claude') return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
    if (entry.name === 'claude-cli') return claudeCliInstalled();
    return false;
  });
}

async function buildProvider(entry) {
  if (entry.name === 'gemini') return geminiProvider(entry);
  if (COMPATIBLE[entry.name]) return compatibleProvider(entry);
  if (entry.name === 'claude') return claudeApiProvider(entry);
  if (entry.name === 'claude-cli') return claudeCliProvider(entry);
  throw new Error(`Unknown AI provider "${entry.name}" in config.json`);
}

// Providers that hit a limit are skipped until it resets, across runs.
const COOLDOWN_FILE = path.join(DATA_DIR, 'ai-cooldowns.json');

function readCooldowns() {
  try {
    return JSON.parse(fs.readFileSync(COOLDOWN_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeCooldowns(map) {
  fs.mkdirSync(DATA_DIR, {recursive: true});
  fs.writeFileSync(COOLDOWN_FILE, JSON.stringify(map, null, 1));
}

/** Next midnight in a time zone (Gemini's daily quotas reset at midnight Pacific). */
export function nextMidnight(timeZone, now = new Date()) {
  const p = zoneParts(now, timeZone);
  const tomorrow = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return zonedToUtc(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), 0, 5, timeZone);
}

export function cooldownUntil(provider, error, now = new Date()) {
  if (error.kind === 'quota') {
    const daily = error.daily || /per.?day|daily|RPD|PerDay|requests per day|day limit/i.test(error.message);
    if (!daily) return new Date(now.getTime() + 3 * 60_000);
    return nextMidnight(provider.id.startsWith('gemini:') ? 'America/Los_Angeles' : 'UTC', now);
  }
  if (error.kind === 'auth') return new Date(now.getTime() + 6 * 3_600_000);
  // "High demand" spells on free models usually pass within minutes.
  if (error.kind === 'unavailable') return new Date(now.getTime() + 2 * 60_000);
  return null;
}

const TRANSIENT = new Set(['unavailable', 'quota', 'bad-output']);

/**
 * The chain. text()/json() return {text|data, provider}. Pass
 * {avoid: provider} to prefer a different model (independent fact-checks).
 * `deadline` (ms timestamp) stops it waiting for busy models past that time.
 */
export async function createLlm(config, {log = () => {}, deadline = Infinity, sleepImpl = sleep} = {}) {
  const entries = availableEntries(config);
  if (!entries.length) {
    throw new Error(
      'No AI provider is set up. Add a free GEMINI_API_KEY to .env (get one at https://aistudio.google.com/apikey, no card needed).',
    );
  }
  const providers = [];
  for (const entry of entries) providers.push(await buildProvider(entry));
  const usage = new Map();

  function order(avoid) {
    const cooldowns = readCooldowns();
    const now = Date.now();
    const ready = providers.filter((p) => !(cooldowns[p.id] && Date.parse(cooldowns[p.id]) > now));
    if (!avoid) return ready;
    const otherFamily = ready.filter((p) => p.family !== avoid.family);
    const sameFamilyOtherModel = ready.filter((p) => p.family === avoid.family && p.id !== avoid.id);
    const same = ready.filter((p) => p.id === avoid.id);
    return [...otherFamily, ...sameFamilyOtherModel, ...same];
  }

  const patienceMs = (config.llm?.patienceMinutes ?? 6) * 60_000;
  const canWait = (ms) => Date.now() + ms < deadline;

  /** One pass down the chain. Returns the reply, or null with the failures recorded. */
  async function pass(method, args, avoid, failures) {
    for (const provider of order(avoid)) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const reply = await provider[method](args);
          const u = usage.get(provider.label) ?? {requests: 0, tokensIn: 0, tokensOut: 0};
          usage.set(provider.label, {requests: u.requests + 1, tokensIn: u.tokensIn + reply.tokensIn, tokensOut: u.tokensOut + reply.tokensOut});
          return {...reply, provider};
        } catch (error) {
          const err = error instanceof ProviderError ? error : new ProviderError(error.message, {kind: 'bad-output'});
          // Worth retrying the same model briefly: a short per-minute limit, a
          // "high demand" spell, or a reply that could not be read.
          const wait =
            err.kind === 'quota' && err.retryAfterMs > 0 && err.retryAfterMs <= 45_000
              ? err.retryAfterMs + 500
              : err.kind === 'unavailable' && attempt < 2
                ? [10_000, 25_000][attempt]
                : err.kind === 'bad-output' && attempt === 0
                  ? 1_000
                  : 0;
          if (wait && canWait(wait)) {
            await sleepImpl(wait);
            continue;
          }
          failures.push({kind: err.kind, text: `${provider.label}: ${err.message}`});
          const until = cooldownUntil(provider, err);
          if (until) writeCooldowns({...readCooldowns(), [provider.id]: until.toISOString()});
          log(`  ${provider.label} could not answer (${err.message.replace(/^[^:]*:\s*/, '').slice(0, 80)}); trying the next free AI`);
          break;
        }
      }
    }
    return null;
  }

  async function run(method, args, {avoid} = {}) {
    const started = Date.now();
    const failures = [];
    for (let round = 0; ; round++) {
      const reply = await pass(method, args, avoid, failures);
      if (reply) return reply;
      // Every model was busy or rate-limited: wait for the soonest one, within limits.
      const allTransient = failures.length > 0 && failures.every((f) => TRANSIENT.has(f.kind));
      const cooldowns = readCooldowns();
      const soonest = Math.min(
        ...providers.map((p) => Math.max(0, Date.parse(cooldowns[p.id] ?? 0) - Date.now())),
      );
      const wait = Math.max(30_000, Math.min(soonest, 120_000));
      const nothingReady = order(avoid).length === 0;
      const maxRounds = config.llm?.maxRounds ?? 4;
      if (round + 1 >= maxRounds || (!allTransient && !nothingReady) || Date.now() - started + wait > patienceMs || !canWait(wait) || soonest > 120_000) break;
      log(`  every free AI is busy; waiting ${Math.round(wait / 1000)} seconds and trying again`);
      await sleepImpl(wait);
    }
    const detail = failures.length ? failures.map((f) => f.text).join('\n- ') : 'every model is resting after hitting its free limit (see data/ai-cooldowns.json)';
    throw new Error(`No free AI could answer:\n- ${detail}`);
  }

  return {
    providers,
    names: providers.map((p) => p.label),
    text: (args, options) => run('text', args, options),
    json: (args, options) => run('json', args, options),
    usageText() {
      const parts = [...usage.entries()].map(([label, u]) => `${label}: ${u.requests} requests, ${u.tokensIn.toLocaleString('en-US')} tokens in, ${u.tokensOut.toLocaleString('en-US')} out`);
      const paid = providers.some((p) => !p.free && usage.has(p.label));
      return parts.length ? `AI usage: ${parts.join('; ')}${paid ? '' : ' (all free tiers, $0)'}` : '';
    },
  };
}

/** One tiny request per available provider, for "shorts doctor". */
export async function testProviders(config) {
  const results = [];
  for (const entry of availableEntries(config)) {
    try {
      const provider = await buildProvider(entry);
      const reply = await provider.text({system: 'You are a test.', prompt: 'Reply with the single word OK.'});
      results.push({label: provider.label, ok: true, detail: reply.text.slice(0, 20)});
    } catch (error) {
      results.push({label: `${entry.name} ${entry.model ?? ''}`.trim(), ok: false, detail: error.message.slice(0, 160)});
    }
  }
  return results;
}
