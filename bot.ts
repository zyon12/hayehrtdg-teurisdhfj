const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const STATE_PATH = (process.env.QTGAME_STATE_PATH ?? '/api/game/state').trim();
const TIMEOUT_MS = 25_000;

type ProbeCase = {
  name: string;
  headers: Record<string, string>;
  body?: string;
};

function baseHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Origin: BASE_URL,
    Referer: `${BASE_URL}/`,
  };
  if (COOKIE) headers.Cookie = COOKIE;
  return headers;
}

const CASES: ProbeCase[] = [
  { name: 'json-empty-obj', headers: { 'Content-Type': 'application/json' }, body: '{}' },
  { name: 'no-body', headers: {} },
  { name: 'empty-text', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: '' },
  { name: 'form-empty', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: '' },
  { name: 'action-state', headers: { 'Content-Type': 'application/json' }, body: '{"action":"state"}' },
  { name: 'type-state', headers: { 'Content-Type': 'application/json' }, body: '{"type":"state"}' },
  { name: 'op-get', headers: { 'Content-Type': 'application/json' }, body: '{"op":"get"}' },
  { name: 'include-all', headers: { 'Content-Type': 'application/json' }, body: '{"include":"all"}' },
];

async function main(): Promise<void> {
  const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const url = `${BASE_URL}${normalized}`;
  console.log(`[Probe:Start] Target: ${url}`);

  for (const c of CASES) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { ...baseHeaders(), ...c.headers },
      ...(c.body !== undefined ? { body: c.body } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const text = await res.text();
    console.log(`[Probe] ${c.name} -> ${res.status} | ${text.slice(0, 220)}`);

    if (res.ok) {
      try {
        const json = JSON.parse(text) as Record<string, unknown>;
        const root =
          json.state && typeof json.state === 'object'
            ? (json.state as Record<string, unknown>)
            : json;
        console.log('[Probe:Keys]', Object.keys(root));
      } catch {
        console.log('[Probe:Raw]', text.slice(0, 400));
      }
      return;
    }
  }

  process.exitCode = 1;
}

void main().catch((err) => {
  console.error('[Probe:Error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
