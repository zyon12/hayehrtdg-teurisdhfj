import { randomUUID } from 'node:crypto';

const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const STATE_PATH = (process.env.QTGAME_STATE_PATH ?? '/api/game').trim();
const ENABLE_ACTIONS = process.env.QTGAME_ENABLE_ACTIONS === 'true';
const TIMEOUT_MS = 25_000;

type GameStateResponse = {
  version?: number;
  now?: number;
  human?: { due?: boolean };
  jobs?: Array<{ title?: string }>;
  game?: {
    role?: string;
    level?: number;
    energy?: number;
    gold?: number;
    tokens?: number;
    wins?: number;
    cup?: { readyAt?: number };
    run?: {
      id?: number;
      end?: number;
      resolved?: boolean;
      job?: { title?: string };
    };
  };
  world?: {
    me?: string;
    rank?: number;
    unreadReports?: number;
  };
};

type GameActionPayload = {
  hero: string;
  version: number;
  request: string;
  action: Record<string, unknown>;
};

function buildHeaders(withJsonBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0',
  };
  if (withJsonBody) {
    headers['Content-Type'] = 'application/json';
    headers.Origin = BASE_URL;
    headers.Referer = `${BASE_URL}/`;
  }
  if (COOKIE) headers.Cookie = COOKIE;
  return headers;
}

async function fetchGameState(): Promise<GameStateResponse> {
  const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const res = await fetch(`${BASE_URL}${normalized}`, {
    method: 'GET',
    headers: buildHeaders(false),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${normalized} -> ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as GameStateResponse;
}

async function postGameAction(
  state: GameStateResponse,
  action: Record<string, unknown>,
): Promise<unknown> {
  const hero = state.world?.me;
  const version = state.version;

  if (!hero || typeof version !== 'number') {
    throw new Error(`Missing hero (${hero}) or version (${version}) in state.`);
  }

  const payload: GameActionPayload = {
    hero,
    version,
    request: randomUUID(),
    action,
  };

  const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const res = await fetch(`${BASE_URL}${normalized}`, {
    method: 'POST',
    headers: buildHeaders(true),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${normalized} -> ${res.status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function main(): Promise<void> {
  const state = await fetchGameState();
  const g = state.game ?? {};
  const w = state.world ?? {};
  const now = state.now ?? Date.now();
  const run = g.run;
  const timeLeftSec = run?.end ? Math.max(0, Math.round((run.end - now) / 1000)) : 0;

  console.log('[QtGame:State]', {
    hero: w.me,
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
    jobsAvailable: state.jobs?.length ?? 0,
    cupReadyInSec: g.cup?.readyAt ? Math.max(0, Math.round((g.cup.readyAt - now) / 1000)) : null,
    run: run
      ? {
          id: run.id,
          job: run.job?.title,
          resolved: Boolean(run.resolved),
          timeLeftSec,
        }
      : null,
  });

  if (!ENABLE_ACTIONS) {
    console.log('[QtGame:Actions] Disabled (set QTGAME_ENABLE_ACTIONS=true to enable).');
    return;
  }

  if (state.human?.due) {
    console.log('[QtGame:Actions] Skipped because human.due is true.');
    return;
  }

  // Otomatis resolve run jika sudah selesai dan belum di-resolve
  if (run?.id !== undefined && !run.resolved && timeLeftSec === 0) {
    console.log(`[QtGame:Action] Resolving run id=${run.id}...`);
    const result = await postGameAction(state, { type: 'resolve', id: run.id });
    console.log('[QtGame:ActionResult]', result);
    return;
  }

  console.log('[QtGame:Actions] No pending actions.');
}

void main().catch((err) => {
  console.error('[QtGame:Error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
