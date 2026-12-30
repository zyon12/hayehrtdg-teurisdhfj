import 'dotenv/config';

const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const STATE_PATH = process.env.QTGAME_STATE_PATH ?? '/api/state';
const TIMEOUT_MS = 25_000;

function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (COOKIE) headers.Cookie = COOKIE;
  return headers;
}

async function main(): Promise<void> {
  const url = `${BASE_URL}${STATE_PATH.startsWith('/') ? '' : '/'}${STATE_PATH}`;
  console.log(`[Probe:Start] Target: ${url}`);

  const res = await fetch(url, {
    headers: buildHeaders(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await res.text();
  console.log(`[Probe] GET ${STATE_PATH} -> ${res.status}`);

  if (!res.ok) {
    console.log(`[Probe:Body] ${text.slice(0, 300)}`);
    process.exitCode = 1;
    return;
  }

  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    const root =
      json.state && typeof json.state === 'object'
        ? (json.state as Record<string, unknown>)
        : json;
    console.log('[Probe:Keys]', Object.keys(root));
  } catch {
    console.log(`[Probe:Raw] ${text.slice(0, 300)}`);
  }
}

void main().catch((err) => {
  console.error('[Probe:Error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
