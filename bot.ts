import crypto from 'node:crypto';

const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const STATE_PATH = process.env.QTGAME_STATE_PATH ?? '/api/game';
const ACTION_PATH = process.env.QTGAME_ACTION_PATH ?? '/api/game';
const COOKIE = (process.env.QTGAME_COOKIE ?? '').trim();

const parseBool = (value: string | undefined, fallback = false): boolean => {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
};

const ENABLE_ACTIONS = parseBool(process.env.QTGAME_ENABLE_ACTIONS, false);
const ENABLE_COMPLETE = parseBool(process.env.QTGAME_ENABLE_COMPLETE, true);
const IGNORE_HUMAN_DUE = parseBool(process.env.QTGAME_IGNORE_HUMAN_DUE, false);

const MAX_WAIT_SEC = Number(process.env.QTGAME_MAX_WAIT_SEC ?? '240');
const WAIT_BUFFER_SEC = Number(process.env.QTGAME_WAIT_BUFFER_SEC ?? '20');
const WAIT_AFTER_START = parseBool(process.env.QTGAME_WAIT_AFTER_START, true);
const JOB_POLL_ATTEMPTS = Number(process.env.QTGAME_JOB_POLL_ATTEMPTS ?? '1');
const JOB_POLL_INTERVAL_MS = Number(process.env.QTGAME_JOB_POLL_INTERVAL_MS ?? '4000');

// Dungeon fallback: hanya saat energy habis, tanpa unlock berbayar, selalu gratis (paid = false)
const MIN_ENERGY_FOR_JOB = 3;
const DUNGEON_INDEX = 0;
const DUNGEON_FLOOR_FALLBACK = 1;
const DUNGEON_PAID = false; // dikunci gratis, tidak bayar koin/gold
const ALLOW_FREE_DUNGEON_UNLOCK = false; // dikunci mati agar tidak memotong gold/koin
const DUNGEON_MIN_LEVEL = 0;
const ENABLE_DUNGEON_RETURN = false; // aktifkan setelah payload Network tab terverifikasi
const DUNGEON_RETURN_TYPE = 'return';

// Batas minimal level per floor (jangan masuk kalau level kurang)
const FLOOR_MIN_LEVELS: Record<number, number> = {
  3: 20,
};

interface JobOption {
  title?: string;
  gold?: number;
  xp?: number;
  sec?: number;
  duration?: number;
  [key: string]: unknown;
}

interface ActiveRun {
  id?: number;
  job?: string;
  resolved?: boolean;
  end?: number;
  endAt?: number;
  timeLeftSec?: number;
  [key: string]: unknown;
}

interface GameStateResponse {
  version?: number;
  now?: number;
  human?: {
    due?: boolean;
    [key: string]: unknown;
  };
  jobs?: JobOption[];
  game?: {
    role?: string;
    level?: number;
    energy?: number;
    gold?: number;
    xp?: number;
    tokens?: number;
    wins?: number;
    jobs?: number;
    cup?: {
      readyAt?: number;
      [key: string]: unknown;
    };
    dungeonAt?: number;
    depths?: number[];
    report?: {
      run?: ActiveRun | null;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  world?: {
    me?: string;
    rank?: number;
    unreadReports?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

function normalizeEpochMs(value: number): number {
  return value < 1e12 ? value * 1000 : value;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildHeaders(hasJsonBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'qtgame-bot/1.0',
  };
  if (COOKIE) headers.Cookie = COOKIE;
  if (hasJsonBody) headers['Content-Type'] = 'application/json';
  return headers;
}

async function fetchGameState(): Promise<GameStateResponse> {
  const res = await fetch(`${BASE_URL}${STATE_PATH}`, {
    method: 'GET',
    headers: buildHeaders(false),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GET ${STATE_PATH} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return (await res.json()) as GameStateResponse;
}

async function postGameAction(
  hero: string,
  version: number,
  action: Record<string, unknown>,
): Promise<GameStateResponse> {
  const payload = {
    hero,
    version,
    request: crypto.randomUUID(),
    action,
  };
  const res = await fetch(`${BASE_URL}${ACTION_PATH}`, {
    method: 'POST',
    headers: buildHeaders(true),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(
      `POST ${ACTION_PATH} (${String(action.type)}) failed (${res.status}): ${text.slice(0, 300)}`,
    );
  }
  return (await res.json()) as GameStateResponse;
}

function getRunTimeLeftSec(state: GameStateResponse, run: ActiveRun | null): number {
  if (!run) return 0;
  if (typeof run.timeLeftSec === 'number') return Math.max(0, Math.ceil(run.timeLeftSec));
  const rawEnd = run.end ?? run.endAt;
  if (typeof rawEnd === 'number') {
    const nowMs = state.now ? normalizeEpochMs(state.now) : Date.now();
    return Math.max(0, Math.ceil((normalizeEpochMs(rawEnd) - nowMs) / 1000));
  }
  return 0;
}

function getCupReadyInSec(state: GameStateResponse): number {
  const rawReadyAt = state.game?.cup?.readyAt;
  if (typeof rawReadyAt !== 'number') return 0;
  const nowMs = state.now ? normalizeEpochMs(state.now) : Date.now();
  return Math.max(0, Math.ceil((normalizeEpochMs(rawReadyAt) - nowMs) / 1000));
}

function getDungeonCooldownSec(state: GameStateResponse): number {
  const rawAt = state.game?.dungeonAt;
  if (typeof rawAt !== 'number') return 0;
  const nowMs = state.now ? normalizeEpochMs(state.now) : Date.now();
  return Math.max(0, Math.ceil((normalizeEpochMs(rawAt) - nowMs) / 1000));
}

function resolveDungeonFloor(state: GameStateResponse, index: number): number {
  const depthVal = state.game?.depths?.[index];
  if (typeof depthVal === 'number' && depthVal >= 0) {
    return depthVal + 1;
  }
  return DUNGEON_FLOOR_FALLBACK;
}

function getFloorMinLevel(floor: number): number {
  return FLOOR_MIN_LEVELS[floor] ?? DUNGEON_MIN_LEVEL;
}

function logState(state: GameStateResponse): void {
  const run = state.game?.report?.run ?? null;
  console.log('[QtGame:State]', {
    hero: state.world?.me,
    version: state.version,
    role: state.game?.role,
    level: state.game?.level,
    energy: Number((state.game?.energy ?? 0).toFixed(2)),
    gold: state.game?.gold,
    tokens: state.game?.tokens,
    wins: state.game?.wins,
    rank: state.world?.rank,
    unreadReports: state.world?.unreadReports,
    humanDue: Boolean(state.human?.due),
    jobsAvailable: state.jobs?.length ?? 0,
    jobsCounter: state.game?.jobs,
    cupReadyInSec: getCupReadyInSec(state),
    dungeonCooldownSec: getDungeonCooldownSec(state),
    depths: state.game?.depths,
    run: run
      ? {
          id: run.id,
          job: run.job,
          resolved: Boolean(run.resolved),
          timeLeftSec: getRunTimeLeftSec(state, run),
        }
      : null,
  });
}

function pickBestJob(jobs: JobOption[]): { slot: number; job: JobOption; gps: number } | null {
  if (!jobs.length) return null;
  const scored = jobs.map((job, slot) => {
    const sec = Math.max(1, Number(job.sec ?? job.duration ?? 60));
    const gold = Number(job.gold ?? 0);
    return { slot, job, gps: gold / sec };
  });

  console.log(
    '[QtGame:Jobs]',
    scored.map((s) => ({
      slot: s.slot,
      title: s.job.title,
      gold: s.job.gold,
      xp: s.job.xp,
      sec: s.job.sec ?? s.job.duration,
      gps: Number(s.gps.toFixed(3)),
    })),
  );

  scored.sort((a, b) => {
    if (Math.abs(b.gps - a.gps) > 0.005) return b.gps - a.gps;
    return Number(b.job.gold ?? 0) - Number(a.job.gold ?? 0);
  });

  return scored[0];
}

async function runFreeDungeonFallback(state: GameStateResponse): Promise<void> {
  const hero = state.world?.me;
  let version = state.version;
  const level = state.game?.level ?? 0;

  if (!hero || typeof version !== 'number') return;

  // 1. Jangan unlock otomatis kalau berpotensi memotong gold/koin
  const currentDepth = state.game?.depths?.[DUNGEON_INDEX];
  if (currentDepth === -1) {
    if (!ALLOW_FREE_DUNGEON_UNLOCK) {
      console.log(
        `[QtGame:DungeonUnlockSkipped] index=${DUNGEON_INDEX} locked (-1); auto-unlock disabled to avoid gold/coin spend.`,
      );
      return;
    }
    if (level < DUNGEON_MIN_LEVEL) {
      console.log(
        `[QtGame:DungeonUnlockSkipped] level=${level} < minLevel=${DUNGEON_MIN_LEVEL}`,
      );
      return;
    }
    try {
      console.log(`[QtGame:Dungeon] Unlocking index=${DUNGEON_INDEX} (lv=${level})...`);
      const res = await postGameAction(hero, version, {
        type: 'unlock',
        index: DUNGEON_INDEX,
      });
      version = typeof res.version === 'number' ? res.version : version + 1;
      state = await fetchGameState();
      logState(state);
    } catch (err) {
      console.warn(
        '[QtGame:DungeonUnlockSkipped]',
        err instanceof Error ? err.message : String(err),
      );
      return;
    }
  }

  // 2. Cek cooldown & syarat level floor sebelum crawl gratis
  const cooldownSec = getDungeonCooldownSec(state);
  if (cooldownSec > 0) {
    console.log(`[QtGame:DungeonCrawlSkipped] cooldown=${cooldownSec}s remaining.`);
    return;
  }

  const floor = resolveDungeonFloor(state, DUNGEON_INDEX);
  const reqLevel = getFloorMinLevel(floor);
  if (level < reqLevel) {
    console.log(
      `[QtGame:DungeonCrawlSkipped] floor=${floor} requires level>=${reqLevel}, current=${level}.`,
    );
    return;
  }

  try {
    console.log(
      `[QtGame:Dungeon] Crawling free index=${DUNGEON_INDEX} floor=${floor} paid=${DUNGEON_PAID}...`,
    );
    const res = await postGameAction(hero, version, {
      type: 'crawl',
      index: DUNGEON_INDEX,
      floor,
      paid: DUNGEON_PAID,
    });
    version = typeof res.version === 'number' ? res.version : version + 1;
    console.log('[QtGame:DungeonCrawlResult]', {
      version: res.version,
      level: res.game?.level,
      gold: res.game?.gold,
      depths: res.game?.depths,
    });

    if (ENABLE_DUNGEON_RETURN) {
      const retRes = await postGameAction(hero, version, {
        type: DUNGEON_RETURN_TYPE,
        index: DUNGEON_INDEX,
      });
      console.log('[QtGame:DungeonReturnResult]', {
        version: retRes.version,
        level: retRes.game?.level,
        gold: retRes.game?.gold,
        depths: retRes.game?.depths,
      });
    }
  } catch (err) {
    console.warn(
      '[QtGame:DungeonCrawlSkipped]',
      err instanceof Error ? err.message : String(err),
    );
  }
}

async function main(): Promise<void> {
  if (!COOKIE) {
    throw new Error('Missing QTGAME_COOKIE environment variable.');
  }

  console.log('[QtGame:Config]', {
    enableActions: ENABLE_ACTIONS,
    enableComplete: ENABLE_COMPLETE,
    ignoreHumanDue: IGNORE_HUMAN_DUE,
    maxWaitSec: MAX_WAIT_SEC,
    waitBufferSec: WAIT_BUFFER_SEC,
    waitAfterStart: WAIT_AFTER_START,
    jobPollAttempts: JOB_POLL_ATTEMPTS,
    jobPollIntervalMs: JOB_POLL_INTERVAL_MS,
    minEnergyForJob: MIN_ENERGY_FOR_JOB,
    dungeonPaid: DUNGEON_PAID,
    allowFreeDungeonUnlock: ALLOW_FREE_DUNGEON_UNLOCK,
    enableDungeonReturn: ENABLE_DUNGEON_RETURN,
  });

  let state = await fetchGameState();
  logState(state);

  if (state.human?.due && !IGNORE_HUMAN_DUE) {
    console.warn('[QtGame:Stop] human.due is true and IGNORE_HUMAN_DUE=false.');
    return;
  }

  if (!ENABLE_ACTIONS) {
    console.log('[QtGame:ReadOnly] ENABLE_ACTIONS=false; exiting.');
    return;
  }

  const hero = state.world?.me;
  if (!hero || typeof state.version !== 'number') {
    throw new Error('Missing hero id or version in game state.');
  }

  // Step 1: Selesaikan run tavern aktif jika ada
  let run = state.game?.report?.run ?? null;
  if (run) {
    const timeLeft = getRunTimeLeftSec(state, run);
    if (timeLeft > 0) {
      const waitSec = timeLeft + WAIT_BUFFER_SEC;
      if (waitSec > MAX_WAIT_SEC) {
        console.log(
          `[QtGame:SkipWait] runId=${run.id} needs ${waitSec}s > maxWait=${MAX_WAIT_SEC}s.`,
        );
        return;
      }
      console.log(`[QtGame:WaitPlan] active runId=${run.id} waiting ${waitSec}s...`);
      await sleep(waitSec * 1000);
      state = await fetchGameState();
      logState(state);
      run = state.game?.report?.run ?? null;
    }

    if (run && !run.resolved && typeof state.version === 'number') {
      console.log(`[QtGame:Action] Resolving run id=${run.id}...`);
      const res = await postGameAction(hero, state.version, { type: 'resolve' });
      console.log('[QtGame:ResolveResult]', {
        version: res.version,
        wins: res.game?.wins,
        xp: res.game?.xp,
        gold: res.game?.gold,
      });
      state = await fetchGameState();
      logState(state);
      run = state.game?.report?.run ?? null;
    }

    if (run && run.resolved && ENABLE_COMPLETE && typeof state.version === 'number') {
      for (let i = 1; i <= JOB_POLL_ATTEMPTS; i++) {
        if ((state.jobs?.length ?? 0) > 0) break;
        console.log(
          `[QtGame:JobPoll] Waiting ${JOB_POLL_INTERVAL_MS}ms for new jobs (${i}/${JOB_POLL_ATTEMPTS})...`,
        );
        await sleep(JOB_POLL_INTERVAL_MS);
        state = await fetchGameState();
      }
      if ((state.jobs?.length ?? 0) === 0 && typeof state.version === 'number') {
        console.log(`[QtGame:Action] Completing (return) run id=${run.id}...`);
        const compRes = await postGameAction(hero, state.version, { type: 'complete' });
        console.log('[QtGame:CompleteResult]', {
          version: compRes.version,
          jobsCount: compRes.jobs?.length ?? 0,
          runId: compRes.game?.report?.run?.id ?? null,
        });
        state = await fetchGameState();
        logState(state);
      }
    }
    return;
  }

  // Step 2: Stamina habis -> fallback dungeon gratis saja
  const currentEnergy = state.game?.energy ?? 0;
  if (currentEnergy < MIN_ENERGY_FOR_JOB) {
    console.log(
      `[QtGame:EnergyLow] energy=${currentEnergy.toFixed(2)} < ${MIN_ENERGY_FOR_JOB}; running free dungeon fallback.`,
    );
    await runFreeDungeonFallback(state);
    return;
  }

  // Step 3: Mulai misi tavern terbaik
  const jobs = state.jobs ?? [];
  const best = pickBestJob(jobs);
  if (!best) {
    console.log('[QtGame:Stop] No tavern jobs available.');
    return;
  }

  const jobSet = state.game?.jobs ?? 0;
  console.log(
    `[QtGame:Action] Starting job slot=${best.slot} set=${jobSet} (${best.job.title}) gps=${best.gps.toFixed(3)}...`,
  );
  const startRes = await postGameAction(hero, state.version, {
    type: 'start',
    slot: best.slot,
    set: jobSet,
  });
  const startedRun = startRes.game?.report?.run ?? null;
  console.log('[QtGame:StartResult]', {
    version: startRes.version,
    runId: startedRun?.id ?? null,
    resolved: Boolean(startedRun?.resolved),
    wins: startRes.game?.wins,
  });

  if (!WAIT_AFTER_START) return;

  const missionSec = Number(best.job.sec ?? best.job.duration ?? 0);
  const totalWaitSec = missionSec + WAIT_BUFFER_SEC;
  if (missionSec <= 0 || totalWaitSec > MAX_WAIT_SEC) {
    console.log(
      `[QtGame:WaitPlan] skip post-start wait (total=${totalWaitSec}s > maxWait=${MAX_WAIT_SEC}s).`,
    );
    return;
  }

  console.log(
    `[QtGame:WaitPlan] phase=post-start runId=${startedRun?.id ?? '?'} mission=${missionSec}s buffer=${WAIT_BUFFER_SEC}s total=${totalWaitSec}s maxWait=${MAX_WAIT_SEC}s`,
  );
  await sleep(totalWaitSec * 1000);

  state = await fetchGameState();
  logState(state);
  run = state.game?.report?.run ?? null;

  if (run && !run.resolved && typeof state.version === 'number') {
    console.log(`[QtGame:Action] Resolving run id=${run.id}...`);
    const resolveRes = await postGameAction(hero, state.version, { type: 'resolve' });
    console.log('[QtGame:ResolveResult]', {
      version: resolveRes.version,
      wins: resolveRes.game?.wins,
      xp: resolveRes.game?.xp,
      gold: resolveRes.game?.gold,
    });
    state = await fetchGameState();
    logState(state);
    run = state.game?.report?.run ?? null;
  }

  if (run && run.resolved && ENABLE_COMPLETE && typeof state.version === 'number') {
    for (let i = 1; i <= JOB_POLL_ATTEMPTS; i++) {
      if ((state.jobs?.length ?? 0) > 0) break;
      console.log(
        `[QtGame:JobPoll] Waiting ${JOB_POLL_INTERVAL_MS}ms for new jobs (${i}/${JOB_POLL_ATTEMPTS})...`,
      );
      await sleep(JOB_POLL_INTERVAL_MS);
      state = await fetchGameState();
    }
    if ((state.jobs?.length ?? 0) === 0 && typeof state.version === 'number') {
      console.log(`[QtGame:Action] Completing (return) run id=${run.id}...`);
      const compRes = await postGameAction(hero, state.version, { type: 'complete' });
      console.log('[QtGame:CompleteResult]', {
        version: compRes.version,
        jobsCount: compRes.jobs?.length ?? 0,
        runId: compRes.game?.report?.run?.id ?? null,
      });
      state = await fetchGameState();
      logState(state);
    }
  }
}

main().catch((err) => {
  console.error('[QtGame:Error]', err instanceof Error ? err.message : err);
  process.exit(1);
});
