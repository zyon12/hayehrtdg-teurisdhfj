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
const IGNORE_STALE_DUNGEON_RUN = parseBool(process.env.QTGAME_IGNORE_STALE_DUNGEON_RUN, false);

const MAX_WAIT_SEC = Number(process.env.QTGAME_MAX_WAIT_SEC ?? '240');
const WAIT_BUFFER_SEC = Number(process.env.QTGAME_WAIT_BUFFER_SEC ?? '20');
const WAIT_AFTER_START = parseBool(process.env.QTGAME_WAIT_AFTER_START, true);
const JOB_POLL_ATTEMPTS = Number(process.env.QTGAME_JOB_POLL_ATTEMPTS ?? '1');
const JOB_POLL_INTERVAL_MS = Number(process.env.QTGAME_JOB_POLL_INTERVAL_MS ?? '4000');

// Prioritas: Dungeon gratis dulu (meski energi belum habis), lalu lanjut Quest/Tavern
const DUNGEON_FIRST = true;
const MIN_ENERGY_FOR_JOB = 1; // ambang minimal untuk mulai quest tavern
const DUNGEON_INDEX_FALLBACK = 0;
const DUNGEON_FLOOR_FALLBACK = 1;
const DUNGEON_PAID = false; // dikunci gratis (tanpa bayar koin/gold)
const ALLOW_FREE_DUNGEON_UNLOCK = false; // dikunci mati agar tidak memotong gold/koin
const DUNGEON_MIN_LEVEL = 0;
const MAX_DUNGEON_FLOOR = Number(process.env.QTGAME_MAX_DUNGEON_FLOOR ?? '10');
const ENABLE_DUNGEON_RETURN = false; // tidak ada request POST Return terdeteksi di Network tab
const DUNGEON_RETURN_TYPE = 'return';

// Batas minimal level karakter per floor (opsional, jangan masuk kalau level kurang)
const FLOOR_MIN_LEVELS: Record<number, number> = {
  3: 20,
};

// Batas floor maksimal per index dungeon (opsional)
const DUNGEON_MAX_FLOORS: Record<number, number> = {
  0: MAX_DUNGEON_FLOOR,
  1: MAX_DUNGEON_FLOOR,
  2: MAX_DUNGEON_FLOOR,
  3: MAX_DUNGEON_FLOOR,
  4: MAX_DUNGEON_FLOOR,
};

const DUNGEON_NAMES: Record<number, string> = {
  0: 'Crumb Catacombs',
  1: 'Gullrock Mine',
  2: 'The Sunken Keep',
  3: 'Witchlight Fen',
  4: 'Cinder Peak',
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
  job?: unknown;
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

interface DungeonInspection {
  index: number;
  name: string;
  depth: number;
  floor: number | null;
  maxFloor: number;
  reqLevel: number;
  estEnemyLevel: number | null;
  eligible: boolean;
  reason: string;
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

// Perkiraan level musuh di floor = depth + 1
// Titik referensi dari screenshot:
// - Index 1 (Gullrock Mine): Floor 4 = Level 64
// - Index 2 (The Sunken Keep): Floor 2 = Level 69
function estimateDungeonEnemyLevel(index: number, depth: number): number {
  const floor = depth + 1;

  if (index === 1 && floor === 4) return 64;
  if (index === 2 && floor === 2) return 69;

  const estimatedBaseByIndex: Record<number, number> = {
    0: 45, // Crumb Catacombs
    1: 61, // Gullrock Mine
    2: 68, // The Sunken Keep
    3: 80, // Witchlight Fen
    4: 95, // Cinder Peak (terkunci)
  };

  const base = estimatedBaseByIndex[index] ?? 50 + index * 10;
  return base + (floor - 1);
}

function getFloorMinLevel(floor: number): number {
  return FLOOR_MIN_LEVELS[floor] ?? DUNGEON_MIN_LEVEL;
}

function getDungeonMaxFloor(index: number): number {
  return DUNGEON_MAX_FLOORS[index] ?? MAX_DUNGEON_FLOOR;
}

// Baca dan audit progres tiap dungeon sebelum memilih target
function inspectDungeons(state: GameStateResponse): DungeonInspection[] {
  const depths = state.game?.depths;
  const level = state.game?.level ?? 0;

  if (!Array.isArray(depths) || depths.length === 0) {
    return [];
  }

  return depths.map((rawDepth, index) => {
    const depth = typeof rawDepth === 'number' ? rawDepth : -1;
    const name = DUNGEON_NAMES[index] ?? `Dungeon #${index}`;
    const maxFloor = getDungeonMaxFloor(index);

    if (depth < 0) {
      const canUnlock = ALLOW_FREE_DUNGEON_UNLOCK;
      return {
        index,
        name,
        depth,
        floor: canUnlock ? DUNGEON_FLOOR_FALLBACK : null,
        maxFloor,
        reqLevel: getFloorMinLevel(DUNGEON_FLOOR_FALLBACK),
        estEnemyLevel: null,
        eligible: canUnlock,
        reason: canUnlock ? 'unlock_allowed' : 'locked',
      };
    }

    const floor = depth + 1;
    const reqLevel = getFloorMinLevel(floor);
    const estEnemyLevel = estimateDungeonEnemyLevel(index, depth);

    if (floor > maxFloor) {
      return {
        index,
        name,
        depth,
        floor,
        maxFloor,
        reqLevel,
        estEnemyLevel,
        eligible: false,
        reason: `max_floor_reached(${floor}>${maxFloor})`,
      };
    }

    if (level < reqLevel) {
      return {
        index,
        name,
        depth,
        floor,
        maxFloor,
        reqLevel,
        estEnemyLevel,
        eligible: false,
        reason: `level_too_low(${level}<${reqLevel})`,
      };
    }

    return {
      index,
      name,
      depth,
      floor,
      maxFloor,
      reqLevel,
      estEnemyLevel,
      eligible: true,
      reason: 'ready',
    };
  });
}

// Pilih dungeon yang lolos pengecekan dengan perkiraan level musuh paling rendah
function pickLowestEnemyLevelDungeon(state: GameStateResponse): DungeonInspection | null {
  const inspected = inspectDungeons(state);
  if (inspected.length === 0) {
    return {
      index: DUNGEON_INDEX_FALLBACK,
      name: DUNGEON_NAMES[DUNGEON_INDEX_FALLBACK] ?? `Dungeon #${DUNGEON_INDEX_FALLBACK}`,
      depth: 0,
      floor: DUNGEON_FLOOR_FALLBACK,
      maxFloor: getDungeonMaxFloor(DUNGEON_INDEX_FALLBACK),
      reqLevel: getFloorMinLevel(DUNGEON_FLOOR_FALLBACK),
      estEnemyLevel: estimateDungeonEnemyLevel(DUNGEON_INDEX_FALLBACK, 0),
      eligible: true,
      reason: 'fallback',
    };
  }

  const eligible = inspected.filter((d) => d.eligible && d.floor !== null);
  if (eligible.length === 0) return null;

  eligible.sort(
    (a, b) =>
      (a.estEnemyLevel ?? Number.MAX_SAFE_INTEGER) - (b.estEnemyLevel ?? Number.MAX_SAFE_INTEGER) ||
      (a.floor ?? 0) - (b.floor ?? 0) ||
      a.index - b.index,
  );
  return eligible[0];
}

function isDungeonRun(run: ActiveRun | null): boolean {
  if (!run || !run.job || typeof run.job !== 'object') return false;
  const job = run.job as Record<string, unknown>;
  const icon = String(job.icon ?? '');
  const title = String(job.title ?? '');
  return Boolean(job.enemy) || icon.startsWith('guardian-') || title.includes('·');
}

function getRunTitle(run: ActiveRun | null): string | undefined {
  if (!run || !run.job || typeof run.job !== 'object') return undefined;
  const title = (run.job as Record<string, unknown>).title;
  return typeof title === 'string' ? title : undefined;
}

function logState(state: GameStateResponse): void {
  const run = state.game?.report?.run ?? null;
  const cdSec = getDungeonCooldownSec(state);
  const nextDungeon = pickLowestEnemyLevelDungeon(state);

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
    dungeonCooldownSec: cdSec,
    dungeonCooldownMin: Math.ceil(cdSec / 60),
    depths: state.game?.depths,
    nextLowestDungeon: nextDungeon
      ? {
          index: nextDungeon.index,
          name: nextDungeon.name,
          depth: nextDungeon.depth,
          floor: nextDungeon.floor,
          estEnemyLevel: nextDungeon.estEnemyLevel,
          reason: nextDungeon.reason,
        }
      : null,
    run: run
      ? {
          id: run.id,
          title: getRunTitle(run),
          isDungeon: isDungeonRun(run),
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

  scored.sort((a, b) => {
    if (Math.abs(b.gps - a.gps) > 0.005) return b.gps - a.gps;
    return Number(b.job.gold ?? 0) - Number(a.job.gold ?? 0);
  });

  return scored[0];
}

async function tryFreeDungeon(state: GameStateResponse): Promise<{
  crawled: boolean;
  state: GameStateResponse;
}> {
  const hero = state.world?.me;
  const version = state.version;

  if (!hero || typeof version !== 'number') {
    console.log('[QtGame:DungeonSkipped] No dungeon run executed (missing hero/version).');
    return { crawled: false, state };
  }

  const inspections = inspectDungeons(state);
  console.log(
    '[QtGame:DungeonCheck]',
    inspections.map((d) => ({
      index: d.index,
      name: d.name,
      depth: d.depth,
      floor: d.floor,
      maxFloor: d.maxFloor,
      estEnemyLevel: d.estEnemyLevel,
      eligible: d.eligible,
      reason: d.reason,
    })),
  );

  const cooldownSec = getDungeonCooldownSec(state);
  if (cooldownSec > 0) {
    console.log(
      `[QtGame:DungeonSkipped] No dungeon run executed (cooldown=${cooldownSec}s remaining).`,
    );
    return { crawled: false, state };
  }

  const target = pickLowestEnemyLevelDungeon(state);
  if (!target || target.floor === null) {
    console.log('[QtGame:DungeonSkipped] No dungeon run executed (no eligible dungeon after check).');
    return { crawled: false, state };
  }

  try {
    console.log(
      `[QtGame:Dungeon] Verified index=${target.index} (${target.name}) depth=${target.depth} -> floor=${target.floor}/${target.maxFloor} estEnemyLvl=${target.estEnemyLevel ?? '?'} paid=${DUNGEON_PAID}...`,
    );
    const res = await postGameAction(hero, version, {
      type: 'crawl',
      index: target.index,
      floor: target.floor,
      paid: DUNGEON_PAID,
    });
    console.log('[QtGame:DungeonCrawlResult]', {
      version: res.version,
      level: res.game?.level,
      gold: res.game?.gold,
      depths: res.game?.depths,
    });

    const nextVersion = typeof res.version === 'number' ? res.version : version + 1;
    if (ENABLE_DUNGEON_RETURN) {
      const retRes = await postGameAction(hero, nextVersion, {
        type: DUNGEON_RETURN_TYPE,
        index: target.index,
      });
      console.log('[QtGame:DungeonReturnResult]', {
        version: retRes.version,
        level: retRes.game?.level,
        gold: retRes.game?.gold,
        depths: retRes.game?.depths,
      });
    }

    const refreshed = await fetchGameState();
    logState(refreshed);
    return { crawled: true, state: refreshed };
  } catch (err) {
    console.warn(
      '[QtGame:DungeonSkipped] No dungeon run executed:',
      err instanceof Error ? err.message : String(err),
    );
    return { crawled: false, state };
  }
}

async function resolveAndCompleteTavernRun(
  state: GameStateResponse,
  hero: string,
  initialRun: ActiveRun,
): Promise<GameStateResponse> {
  let currentState = state;
  let run: ActiveRun | null = initialRun;

  if (run && isDungeonRun(run)) {
    console.log(
      `[QtGame:DungeonRunActive] id=${run.id} title="${getRunTitle(run) ?? ''}" resolved=${Boolean(run.resolved)}; skipping tavern resolve/complete.`,
    );
    return currentState;
  }

  const timeLeft = getRunTimeLeftSec(currentState, run);
  if (timeLeft > 0) {
    const waitSec = timeLeft + WAIT_BUFFER_SEC;
    if (waitSec > MAX_WAIT_SEC) {
      console.log(
        `[QtGame:SkipWait] runId=${run.id} needs ${waitSec}s > maxWait=${MAX_WAIT_SEC}s.`,
      );
      return currentState;
    }
    console.log(`[QtGame:WaitPlan] active runId=${run.id} waiting ${waitSec}s...`);
    await sleep(waitSec * 1000);
    currentState = await fetchGameState();
    logState(currentState);
    run = currentState.game?.report?.run ?? null;
  }

  if (run && isDungeonRun(run)) {
    console.log(
      `[QtGame:DungeonRunActive] id=${run.id} title="${getRunTitle(run) ?? ''}" resolved=${Boolean(run.resolved)}; skipping tavern resolve/complete.`,
    );
    return currentState;
  }

  if (run && !run.resolved && typeof currentState.version === 'number') {
    console.log(`[QtGame:Action] Resolving run id=${run.id}...`);
    const res = await postGameAction(hero, currentState.version, { type: 'resolve' });
    console.log('[QtGame:ResolveResult]', {
      version: res.version,
      wins: res.game?.wins,
      gold: res.game?.gold,
    });
    currentState = await fetchGameState();
    logState(currentState);
    run = currentState.game?.report?.run ?? null;
  }

  if (
    run &&
    !isDungeonRun(run) &&
    run.resolved &&
    ENABLE_COMPLETE &&
    typeof currentState.version === 'number'
  ) {
    for (let i = 1; i <= JOB_POLL_ATTEMPTS; i++) {
      if ((currentState.jobs?.length ?? 0) > 0) break;
      console.log(
        `[QtGame:JobPoll] Waiting ${JOB_POLL_INTERVAL_MS}ms for new jobs (${i}/${JOB_POLL_ATTEMPTS})...`,
      );
      await sleep(JOB_POLL_INTERVAL_MS);
      currentState = await fetchGameState();
    }
    if ((currentState.jobs?.length ?? 0) === 0 && typeof currentState.version === 'number') {
      console.log(`[QtGame:Action] Completing (return) run id=${run.id}...`);
      const compRes = await postGameAction(hero, currentState.version, { type: 'complete' });
      console.log('[QtGame:CompleteResult]', {
        version: compRes.version,
        jobsCount: compRes.jobs?.length ?? 0,
      });
      currentState = await fetchGameState();
      logState(currentState);
    }
  }

  return currentState;
}

async function startAndMaybeWaitQuest(state: GameStateResponse): Promise<void> {
  const hero = state.world?.me;
  const version = state.version;
  if (!hero || typeof version !== 'number') return;

  const currentEnergy = state.game?.energy ?? 0;
  if (currentEnergy < MIN_ENERGY_FOR_JOB) {
    console.log(
      `[QtGame:QuestSkip] energy=${currentEnergy.toFixed(2)} < ${MIN_ENERGY_FOR_JOB}.`,
    );
    return;
  }

  const jobs = state.jobs ?? [];
  const best = pickBestJob(jobs);
  if (!best) {
    console.log('[QtGame:QuestSkip] No tavern jobs available.');
    return;
  }

  const jobSet = state.game?.jobs ?? 0;
  console.log(
    `[QtGame:Action] Starting job slot=${best.slot} set=${jobSet} (${best.job.title})...`,
  );
  const startRes = await postGameAction(hero, version, {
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

  console.log(`[QtGame:WaitPlan] waiting ${totalWaitSec}s for quest...`);
  await sleep(totalWaitSec * 1000);

  const refreshed = await fetchGameState();
  logState(refreshed);
  const run = refreshed.game?.report?.run ?? null;
  if (run) {
    await resolveAndCompleteTavernRun(refreshed, hero, run);
  }
}

async function main(): Promise<void> {
  if (!COOKIE) throw new Error('Missing QTGAME_COOKIE environment variable.');

  console.log('[QtGame:Config]', {
    enableActions: ENABLE_ACTIONS,
    enableComplete: ENABLE_COMPLETE,
    ignoreHumanDue: IGNORE_HUMAN_DUE,
    ignoreStaleDungeonRun: IGNORE_STALE_DUNGEON_RUN,
    dungeonFirst: DUNGEON_FIRST,
    minEnergyForJob: MIN_ENERGY_FOR_JOB,
    maxDungeonFloor: MAX_DUNGEON_FLOOR,
    dungeonPaid: DUNGEON_PAID,
    allowFreeDungeonUnlock: ALLOW_FREE_DUNGEON_UNLOCK,
    enableDungeonReturn: ENABLE_DUNGEON_RETURN,
  });

  let state = await fetchGameState();
  logState(state);

  if (state.human?.due && !IGNORE_HUMAN_DUE) {
    console.warn('[QtGame:Stop] human.due is true and IGNORE_HUMAN_DUE=false.');
    console.log('[QtGame:DungeonSkipped] No dungeon run executed (human.due).');
    return;
  }

  if (!ENABLE_ACTIONS) {
    console.log('[QtGame:ReadOnly] ENABLE_ACTIONS=false; exiting.');
    console.log('[QtGame:DungeonSkipped] No dungeon run executed (read-only mode).');
    return;
  }

  const hero = state.world?.me;
  if (!hero || typeof state.version !== 'number') {
    throw new Error('Missing hero id or version in game state.');
  }

  // Step 1: Jika ada run aktif, selesaikan dulu (skip kalau itu dungeon run)
  const activeRun = state.game?.report?.run ?? null;
  let hasBlockingRun = false;

  if (activeRun) {
    state = await resolveAndCompleteTavernRun(state, hero, activeRun);
    const remainingRun = state.game?.report?.run ?? null;
    if (remainingRun) {
      const isStaleDungeon =
        isDungeonRun(remainingRun) &&
        !remainingRun.resolved &&
        getRunTimeLeftSec(state, remainingRun) === 0;

      if (IGNORE_STALE_DUNGEON_RUN && isStaleDungeon) {
        console.warn(
          `[QtGame:StaleDungeonRun] Ignoring id=${remainingRun.id} for tavern resolve; checking free dungeon.`,
        );
      } else {
        hasBlockingRun = true;
      }
    }
  }

  if (hasBlockingRun) {
    console.log('[QtGame:DungeonSkipped] No dungeon run executed (active/blocking run present).');
    return;
  }

  // Step 2: Audit floor tiap dungeon lalu coba dungeon gratis dengan estimasi level musuh paling rendah
  let dungeonExecuted = false;
  if (DUNGEON_FIRST) {
    const d = await tryFreeDungeon(state);
    state = d.state;
    dungeonExecuted = d.crawled;
    const postDungeonRun = state.game?.report?.run ?? null;
    if (postDungeonRun && postDungeonRun.id !== activeRun?.id) {
      console.log('[QtGame:DungeonPending] New run after crawl; deferring quest to next cycle.');
      return;
    }
  }

  if (!dungeonExecuted) {
    console.log('[QtGame:DungeonSkipped] No dungeon run executed in this cycle.');
  }

  // Step 3: Dungeon sedang cooldown / tidak siap -> langsung lanjut Quest / Tavern
  try {
    await startAndMaybeWaitQuest(state);
  } catch (err) {
    console.warn('[QtGame:QuestSkip]', err instanceof Error ? err.message : String(err));
  }
}

main().catch((err) => {
  console.error('[QtGame:Error]', err instanceof Error ? err.message : err);
  process.exit(1);
});
