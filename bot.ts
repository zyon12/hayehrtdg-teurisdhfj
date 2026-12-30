const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const STATE_PATH = (process.env.QTGAME_STATE_PATH ?? '/api/game/state').trim();
const TIMEOUT_MS = 25_000;

const KEYS = ['action', 'type', 'command', 'cmd', 'endpoint', 'route', 'op', 'method'];
const VALUES = [
  'get_state',
  'getState',
  'fetch_state',
  'load',
  'sync',
  'init',
  'bootstrap',
  'status',
  'info',
  'me',
  'snapshot',
  'tavern',
  'game',
];

function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Origin: BASE_URL,
    Referer: `${BASE_URL}/`,
  };
  if (COOKIE) headers.Cookie = COOKIE;
  return headers;
}

async function main(): Promise<void> {
  const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const url = `${BASE_URL}${normalized}`;
  console.log(`[Probe:Start] Target: ${url}`);

  for (const key of KEYS) {
    for (const val of VALUES) {
      const payload = JSON.stringify({ [key]: val });
      const res = await fetch(url, {
        method: 'POST',
        headers: buildHeaders(),
        body: payload,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      const text = await res.text();
      if (res.status !== 404 && res.status !== 400) {
        console.log(`[Probe:HIT] ${payload} -> ${res.status} | ${text.slice(0, 400)}`);
        if (res.ok) return;
      }
    }
  }

  console.log('[Probe:Done] Semua kombinasi key/value mengembalikan 400/404.');
  process.exitCode = 1;
}

void main().catch((err) => {
  console.error('[Probe:Error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
