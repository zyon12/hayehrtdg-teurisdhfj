import { randomUUID } from 'node:crypto';

const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const STATE_PATH = (process.env.QTGAME_STATE_PATH ?? '/api/game').trim();
const ENABLE_ACTIONS = process.env.QTGAME_ENABLE_ACTIONS === 'true';
const IGNORE_HUMAN_DUE = process.env.QTGAME_IGNORE_HUMAN_DUE === 'true';
const TIMEOUT_MS = 25_000;

type JobItem = {
  title?: string;
  seconds?: number;
  costSeconds?: number;
  xp?: number;
  gold?: number;
};

type GameStateResponse = {
  version?: number;
  now?: number;
  human?: { site?: string; due?: boolean };
  jobs?: JobItem[];
  game?: {
    role?: string;
    level?: number;
    energy?: number;
    gold?: number;
    tokens?: number;
    wins?: number;
    jobs?: number;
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
  hero: string,
  version: number,
  action: Record<string, unknown>,
): Promise<unknown> {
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

function pickBestJobSlot(jobs: JobItem[]): number {
  if (jobs.length === 0) return -1;
  let bestIdx = 0;
  let bestScore = -Infinity;

  jobs.forEach((job, idx) => {
    const dur = Math.max(1, job.costSeconds ?? job.seconds ?? 60);
    const reward = (job.xp ?? 0) + (job.gold ?? 0) * 20;
    const score = reward / dur;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  });

  return bestIdx;
}

function logState(state: GameStateResponse): void {
  const g = state.game ?? {};
  const w = state.world ?? {};
  const now = state.now ?? Date.now();
  const run = g.run;
  const timeLeftSec = run?.end ? Math.max(0, Math.round((run.end - now) / 1000)) : 0;
  const jobs = state.jobs ?? [];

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
    jobsAvailable: jobs.length,
    jobsCounter: g.jobs,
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
}

function canProceedWithHumanFlag(state: GameStateResponse): boolean {
  if (!state.human?.due) return true;
  if (IGNORE_HUMAN_DUE) {
    console.log('[QtGame:Actions] Proceeding despite human.due=true (QTGAME_IGNORE_HUMAN_DUE=true).');
    return true;
  }
  return false;
}

async function main(): Promise<void> {
  if (!COOKIE) {
    throw new Error('Missing QTGAME_COOKIE environment variable.');
  }

  let state = await fetchGameState();
  logState(state);

  if (!ENABLE_ACTIONS) {
    console.log('[QtGame:Actions] Disabled (set QTGAME_ENABLE_ACTIONS=true to enable).');
    return;
  }

  if (!canProceedWithHumanFlag(state)) {
    console.log('[QtGame:Actions] Skipped because human.due is true.');
    return;
  }

  const now = state.now ?? Date.now();
  const run = state.game?.run;
  const timeLeftSec = run?.end ? Math.max(0, Math.round((run.end - now) / 1000)) : 0;

  // 1. Resolve run yang sudah selesai lalu refresh state agar jobs terbaru terbaca
  if (run?.id !== undefined && !run.resolved && timeLeftSec === 0) {
    if (!state.world?.me || typeof state.version !== 'number') {
      throw new Error('Missing hero or version for resolve.');
    }
    console.log(`[QtGame:Action] Resolving run id=${run.id}...`);
    const result = await postGameAction(state.world.me, state.version, {
      type: 'resolve',
      id: run.id,
    });
    console.log('[QtGame:ActionResult]', result);
    state = await fetchGameState();
    logState(state);

    if (!canProceedWithHumanFlag(state)) {
      console.log('[QtGame:Actions] Stopped after resolve because human.due is true.');
      return;
    }
  }

  // 2. Start job terbaik jika tidak ada run aktif (atau sudah resolved)
  const latestRun = state.game?.run;
  const canStartJob = !latestRun || Boolean(latestRun.resolved);
  if (!canStartJob) {
    console.log('[QtGame:Actions] Active run still in progress.');
    return;
  }

  const jobs = state.jobs ?? [];
  const slot = pickBestJobSlot(jobs);
  const jobSet = typeof state.game?.jobs === 'number' ? state.game.jobs : latestRun?.id;

  if (
    slot >= 0 &&
    typeof jobSet === 'number' &&
    state.world?.me &&
    typeof state.version === 'number'
  ) {
    console.log(
      `[QtGame:Action] Starting job slot=${slot} set=${jobSet} (${jobs[slot]?.title ?? 'unknown'})...`,
    );
    const result = await postGameAction(state.world.me, state.version, {
      type: 'start',
      slot,
      set: jobSet,
    });
    console.log('[QtGame:ActionResult]', result);
    return;
  }

  console.log('[QtGame:Actions] No pending actions.');
}

void main().catch((err) => {
  console.error('[QtGame:Error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
