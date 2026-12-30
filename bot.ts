const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const STATE_PATH = (process.env.QTGAME_STATE_PATH ?? '/api/game/state').trim();
const TIMEOUT_MS = 25_000;

type GameStateResponse = {
  dev?: boolean;
  version?: number;
  now?: number;
  game?: {
    role?: string;
    level?: number;
    xp?: number;
    energy?: number;
    gold?: number;
    tokens?: number;
    wins?: number;
    misses?: number;
    arenaWins?: number;
    jobs?: number;
    cup?: { pick?: number; amount?: number; answer?: number; readyAt?: number };
  };
  human?: { site?: string; due?: boolean };
  jobs?: Array<{ title?: string }>;
  world?: {
    me?: string;
    rank?: number;
    unreadReports?: number;
    unreadMessages?: number;
    rivals?: string[];
  };
};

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

async function fetchGameState(): Promise<GameStateResponse> {
  const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const url = `${BASE_URL}${normalized}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`POST ${normalized} -> ${res.status}: ${text.slice(0, 300)}`);
  }

  return JSON.parse(text) as GameStateResponse;
}

async function main(): Promise<void> {
  const state = await fetchGameState();
  const g = state.game ?? {};
  const w = state.world ?? {};

  console.log('[QtGame:State]', {
    version: state.version,
    role: g.role,
    level: g.level,
    energy: g.energy !== undefined ? Number(g.energy.toFixed(2)) : undefined,
    gold: g.gold,
    tokens: g.tokens,
    wins: g.wins,
    rank: w.rank,
    unreadReports: w.unreadReports,
    humanDue: state.human?.due ?? false,
    jobsCount: state.jobs?.length ?? 0,
    cupReadyAt: g.cup?.readyAt,
  });
}

void main().catch((err) => {
  console.error('[QtGame:Error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
