const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const STATE_PATH = (process.env.QTGAME_STATE_PATH ?? '/api/game/state').trim();
const TIMEOUT_MS = 25_000;

function buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extra,
  };
  if (COOKIE) headers.Cookie = COOKIE;
  return headers;
}

async function main(): Promise<void> {
  const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const url = `${BASE_URL}${normalized}`;
  console.log(`[Probe:Start] Target: ${url}`);

  // Cek metode yang diizinkan jika server menyertakan header Allow
  const optRes = await fetch(url, {
    method: 'OPTIONS',
    headers: buildHeaders(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const allow = optRes.headers.get('allow');
  console.log(`[Probe] OPTIONS ${normalized} -> ${optRes.status}${allow ? ` (Allow: ${allow})` : ''}`);

  // Coba POST dengan body kosong JSON
  const postRes = await fetch(url, {
    method: 'POST',
    headers: buildHeaders({ 'Content-Type': 'application/json' }),
    body: '{}',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await postRes.text();
  console.log(
    `[Probe] POST ${normalized} -> ${postRes.status} (${postRes.headers.get('content-type') ?? 'no-ct'})`,
  );

  if (!postRes.ok) {
    console.log(`[Probe:Body] ${text.slice(0, 500)}`);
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
    console.log(`[Probe:Raw] ${text.slice(0, 500)}`);
  }
}

void main().catch((err) => {
  console.error('[Probe:Error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
