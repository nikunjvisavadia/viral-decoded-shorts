// Small fetch helpers shared by the free data sources.

// A generic client name: no personal details are ever sent to outside services.
export const USER_AGENT = 'TrendShorts/0.2 (personal non-commercial tool)';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET a URL as text. Retries 429 and 5xx responses a couple of times, waiting
 * as long as the server asks (capped). Never throws on HTTP errors: check `ok`.
 */
export async function fetchText(url, {headers = {}, timeoutMs = 20000, retries = 2, fetchImpl = fetch} = {}) {
  let last = {ok: false, status: 0, text: '', error: ''};
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetchImpl(url, {
        headers: {'User-Agent': USER_AGENT, Accept: '*/*', ...headers},
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      last = {ok: response.ok, status: response.status, text, error: ''};
      if (response.ok || (response.status !== 429 && response.status < 500)) return last;
      const retryAfter = Number(response.headers?.get?.('retry-after'));
      await sleep(Math.min(15000, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * (attempt + 1)));
    } catch (error) {
      last = {ok: false, status: 0, text: '', error: error.message};
      if (attempt < retries) await sleep(1500 * (attempt + 1));
    }
  }
  return last;
}

export async function fetchJson(url, options) {
  const result = await fetchText(url, options);
  if (!result.ok) return {...result, json: null};
  try {
    return {...result, json: JSON.parse(result.text)};
  } catch {
    return {...result, ok: false, json: null, error: 'response was not JSON'};
  }
}

/** Runs async jobs with at most `limit` in flight; results keep input order. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({length: Math.min(limit, items.length)}, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}
