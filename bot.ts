const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const CUSTOM_PATH = process.env.QTGAME_STATE_PATH?.trim();
const TIMEOUT_MS = 25_000;

const CANDIDATE_PATHS = [
  ...(CUSTOM_PATH ? [CUSTOM_PATH] : []),
  '/api/state',
  '/api/game/state',
  '/api/tavern/state',
  '/api/player/state',
  '/api/me',
  '/api/session',
  '/api/bootstrap',
  '/api/init',
  '/api/world',
];

function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (COOKIE) headers.Cookie = COOKIE;
  return headers;
}

async function probePath(path: string): Promise<boolean> {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const url = `${BASE_URL}${normalized}`;
  const res = await fetch(url, {
    headers: buildHeaders(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await res.text();
  console.log(`[Probe] GET ${normalized} -> ${res.status} (${res.headers.get('content-type') ?? 'no-ct'})`);

  if (res.status === 404) return false;

  if (!res.ok) {
    console.log(`[Probe:Body] ${text.slice(0, 300)}`);
    return false;
  }

  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    const root =
      json.state && typeof json.state === 'object'
        ? (json.state as Record<string, unknown>)
        : json;
    console.log('[Probe:Keys]', Object.keys(root));
    return true;
  } catch {
    console.log(`[Probe:Raw] ${text.slice(0, 300)}`);
    return false;
  }
}

async function main(): Promise<void> {
  console.log(`[Probe:Start] Target: ${BASE_URL}`);
  const uniquePaths = [...new Set(CANDIDATE_PATHS)];

  for (const path of uniquePaths) {
    const found = await probePath(path);
    if (found) return;
  }

  console.log('[Probe:Done] Tidak ada kandidat endpoint yang mengembalikan 200 JSON.');
  process.exitCode = 1;
}

void main().catch((err) => {
  console.error('[Probe:Error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
