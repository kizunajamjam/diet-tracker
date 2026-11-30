// 永続化とスキーマ移行
//
// - 旧データ（v1）: localStorage['diet-tracker-v1'] = { 'YYYY-MM-DD': { weight, tasks } }
//   → 一切書き換えず、そのままバックアップとして残す。
// - 新データ（v2〜）: localStorage['condition-tracker'] = { schemaVersion, settings, weights, runs, planSessions, legacy, meta }
//
// 移行は「純粋関数 migrate()」と「入出力 loadState()/saveState()」に分離し、テスト可能にしている。
// 将来の項目追加（食事・筋トレ・回復など）は MIGRATIONS に関数を追加して schemaVersion を上げる。

import { DEFAULT_SETTINGS } from '../core/config.js';
import { toSeries, latestEntry, buildDesiredPlan } from '../core/weight.js';
import { addDays } from '../core/date.js';

export const V1_KEY = 'diet-tracker-v1';
export const STATE_KEY = 'condition-tracker';
export const SCHEMA_VERSION = 3;

const clone = (o) => JSON.parse(JSON.stringify(o));

export function createEmptyState(today) {
  return {
    schemaVersion: SCHEMA_VERSION,
    settings: clone(DEFAULT_SETTINGS),
    weights: {},
    runs: [],
    planSessions: [],
    // 第2段階で使用（スキーマは先に用意しておく）
    meals: [],
    mealPresets: [],
    strength: [],
    recovery: {},
    legacy: null,
    meta: { createdAt: today, migratedFrom: null, planGeneratedAt: null },
  };
}

/** v1 の内容を v2 形式に変換（v1 自体は変更しない） */
export function fromV1(v1, today) {
  const state = createEmptyState(today);
  state.schemaVersion = 2;
  const tasks = {};
  for (const [date, entry] of Object.entries(v1 || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !entry || typeof entry !== 'object') continue;
    const w = typeof entry.weight === 'number' ? entry.weight : parseFloat(entry.weight);
    if (Number.isFinite(w) && w > 30 && w < 250) state.weights[date] = { weight: Math.round(w * 10) / 10 };
    if (entry.tasks && Object.keys(entry.tasks).length) tasks[date] = { ...entry.tasks };
  }
  state.legacy = { source: V1_KEY, plan: 'スープダイエット計画（2026/5/25〜6/20）', tasks };
  state.meta.migratedFrom = 1;
  return state;
}

/** 減量計画の初期値（希望値）を最新体重から作る */
export function initWeightPlan(state, today) {
  const series = toSeries(state.weights);
  const recent = latestEntry(series, today);
  const startWeight = recent && recent.date >= addDays(today, -14) ? recent.weight : state.settings.body.defaultStartWeight;
  state.settings.weightPlan.milestones = buildDesiredPlan(today, startWeight, state.settings.weightPlan.desiredSteps);
  state.settings.weightPlan.source = 'desired';
  return state;
}

// schemaVersion n → n+1
export const MIGRATIONS = {
  // v2 → v3: 第2段階用のコレクションを追加、設定の不足キーを補完
  2: (s) => {
    s.meals ??= [];
    s.mealPresets ??= [];
    s.strength ??= [];
    s.recovery ??= {};
    s.settings = deepMergeDefaults(s.settings, DEFAULT_SETTINGS);
    s.schemaVersion = 3;
    return s;
  },
};

function deepMergeDefaults(obj, defaults) {
  const out = { ...(obj || {}) };
  for (const [k, dv] of Object.entries(defaults)) {
    if (out[k] === undefined) out[k] = clone(dv);
    else if (dv && typeof dv === 'object' && !Array.isArray(dv) && out[k] && typeof out[k] === 'object') out[k] = deepMergeDefaults(out[k], dv);
  }
  return out;
}

/**
 * 保存済みデータから現在のスキーマの state を得る（純粋関数）。
 * @returns {{ state, changed: boolean }}
 */
export function migrate({ v1, current }, today) {
  let state;
  let changed = false;
  if (current && typeof current === 'object' && current.schemaVersion) {
    state = clone(current);
  } else if (v1 && typeof v1 === 'object' && Object.keys(v1).length) {
    state = fromV1(v1, today);
    changed = true;
  } else {
    state = createEmptyState(today);
    state.schemaVersion = 2;
    changed = true;
  }
  if (state.schemaVersion > SCHEMA_VERSION) {
    throw new Error(`データのバージョン(${state.schemaVersion})がアプリ(${SCHEMA_VERSION})より新しいため読み込めません`);
  }
  while (state.schemaVersion < SCHEMA_VERSION) {
    const step = MIGRATIONS[state.schemaVersion];
    if (!step) throw new Error(`schemaVersion ${state.schemaVersion} からの移行手順がありません`);
    state = step(state);
    changed = true;
  }
  if (!state.settings.weightPlan.milestones?.length) {
    initWeightPlan(state, today);
    changed = true;
  }
  return { state, changed };
}

function readJSON(storage, key) {
  const raw = storage.getItem(key);
  if (raw == null) return null;
  try { return JSON.parse(raw); } catch { return { __corrupt: raw }; }
}

/**
 * storage（localStorage 互換）から読み込み、必要なら移行して保存する。
 * 既存データが壊れていた場合は上書きせず退避キーに保存する。
 */
export function loadState(storage, today) {
  const current = readJSON(storage, STATE_KEY);
  if (current && current.__corrupt) {
    storage.setItem(`${STATE_KEY}-corrupt-${Date.now()}`, current.__corrupt);
  }
  const v1 = readJSON(storage, V1_KEY);
  const { state, changed } = migrate({ v1: v1 && !v1.__corrupt ? v1 : null, current: current && !current.__corrupt ? current : null }, today);
  if (changed) {
    // 移行前の状態をバックアップしてから保存
    if (current && !current.__corrupt && current.schemaVersion !== state.schemaVersion) {
      storage.setItem(`${STATE_KEY}-backup-v${current.schemaVersion}`, JSON.stringify(current));
    }
    saveState(storage, state);
  }
  return state;
}

export function saveState(storage, state) {
  storage.setItem(STATE_KEY, JSON.stringify(state));
}

/** インポート用：JSON テキストを検証して state にする */
export function parseImport(text, today) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('JSON の形式が正しくありません'); }
  if (!data || typeof data !== 'object') throw new Error('データが空です');
  if (data.schemaVersion) {
    if (typeof data.weights !== 'object' || !Array.isArray(data.runs)) throw new Error('必要な項目（weights / runs）がありません');
    return migrate({ current: data }, today).state;
  }
  // v1 形式（旧アプリのデータ）も受け付ける
  return migrate({ v1: data }, today).state;
}
