import { randomUUID } from 'node:crypto';

const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const STATE_PATH = (process.env.QTGAME_STATE_PATH ?? '/api/game').trim();
const ENABLE_ACTIONS = parseBool(process.env.QTGAME_ENABLE_ACTIONS);
const ENABLE_COMPLETE = parseBool(process.env.QTGAME_ENABLE_COMPLETE ?? 'false');
const IGNORE_HUMAN_DUE = parseBool(process.env.QTGAME_IGNORE_HUMAN_DUE);
const MAX_WAIT_SEC = Number(process.env.QTGAME_MAX_WAIT_SEC ?? '240');
const WAIT_BUFFER_SEC = Number(process.env.QTGAME_WAIT_BUFFER_SEC ?? '20');
const WAIT_AFTER_START = parseBool(process.env.QTGAME_WAIT_AFTER_START ?? 'true');
const JOB_POLL_ATTEMPTS = Number(process.env.QTGAME_JOB_POLL_ATTEMPTS ?? '4');
const JOB_POLL_INTERVAL_MS = Number(process.env.QTGAME_JOB_POLL_INTERVAL_MS ?? '4000');
const TIMEOUT_MS = 25_000;

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDuration(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}m${secs}s`;
}

type JobItem = {
  title?: string;
  seconds?: number;
  costSeconds?: number;
  xp?: number;
  gold?: number;
  goldReward?: number;
  reward?: unknown;
  rewards?: unknown;
  loot?: unknown;
  drops?: unknown;
  gear?: unknown;
  item?: unknown;
  items?: unknown;
  slots?: unknown;
};

type JobTier = 'low' | 'medium' | 'high';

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
    xp?: number;
    cup?: { readyAt?: number };
    run?: {
      id?: number;
      start?: number;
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

const GEAR_KEYWORDS = [
  'armor',
  'weapon',
  'sword',
  'bow',
  'staff',
  'dagger',
  'axe',
  'shield',
  'helm',
  'helmet',
  'hood',
  'robe',
  'robes',
  'chest',
  'boots',
  'feet',
  'gloves',
  'grips',
  'hands',
  'belt',
  'waist',
  'ring',
  'amulet',
  'gear',
  'equip',
  'equipment',
  'senjata',
  'zirah',
  'baju',
  'sepatu',
  'sarung',
  'sabuk',
];

function buildHeaders(withJsonBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0',
  };
  if (withJsonBody) {
    headers['Content-Type'] = 'application/json';
    headers.Origin = BASE_URL;
    headers.Referer = `${BASE_URL}/`; } if (COOKIE) headers.Cookie = COOKIE; return headers; }  async function fetchGameState(): Promise<GameStateResponse> { const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const res = await fetch(`${BASE_URL}${normalized}`, {
    method: 'GET',
    headers: buildHeaders(false),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${normalized} ->${res.status}: ${text.slice(0, 300)}`); return JSON.parse(text) as GameStateResponse; }  async function postGameAction( hero: string, version: number, action: Record<string, unknown>, ): Promise<unknown> { const payload: GameActionPayload = { hero, version, request: randomUUID(), action, };  const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const res = await fetch(`${BASE_URL}${normalized}`, {
    method: 'POST',
    headers: buildHeaders(true),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${normalized} ->${res.status
