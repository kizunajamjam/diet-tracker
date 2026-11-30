// データ操作の窓口（UI はここだけを通して state を変更する）
// すべての変更はバリデーション → 保存 → 購読者への通知 の順で行う。

import { loadState, saveState, parseImport } from './storage.js';
import { validateWeight, validateRun, validatePlanSession, validateSkip, validateMilestones } from '../core/validation.js';
import { generatePlan, mergeRegeneratedPlan } from '../core/plan.js';
import { weekStart } from '../core/date.js';

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class ValidationError extends Error {
  constructor(errors) {
    super(Object.values(errors)[0] || '入力内容を確認してください');
    this.errors = errors;
  }
}

export class Repo {
  /**
   * @param {Storage} storage localStorage 互換
   * @param {() => string} todayFn
   */
  constructor(storage, todayFn) {
    this.storage = storage;
    this.today = todayFn;
    this.state = loadState(storage, todayFn());
    this.listeners = new Set();
    if (!this.state.meta.planGeneratedAt && this.state.planSessions.length === 0) {
      this.state.planSessions = this.buildPlan(weekStart(todayFn()));
      this.state.meta.planGeneratedAt = todayFn();
      this.persist(false);
    }
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  persist(notify = true) {
    saveState(this.storage, this.state);
    if (notify) this.listeners.forEach((fn) => fn(this.state));
  }

  get settings() { return this.state.settings; }

  racePaceSec() {
    const r = this.state.settings.race;
    return r.targetTimeSec / r.distanceKm;
  }

  // ---------- 体重 ----------
  upsertWeight(date, weight) {
    const res = validateWeight({ date, weight }, { today: this.today() });
    if (!res.ok) throw new ValidationError(res.errors);
    this.state.weights[res.value.date] = { ...(this.state.weights[res.value.date] || {}), weight: res.value.weight };
    this.persist();
    return res.value;
  }

  deleteWeight(date) {
    delete this.state.weights[date];
    this.persist();
  }

  // ---------- ランニング ----------
  addRun(input) {
    const res = validateRun(input, { today: this.today() });
    if (!res.ok) throw new ValidationError(res.errors);
    const now = new Date().toISOString();
    const run = { id: newId(), ...res.value, createdAt: now, updatedAt: now };
    this.state.runs.push(run);
    this.sortRuns();
    this.persist();
    return run;
  }

  updateRun(id, input) {
    const idx = this.state.runs.findIndex((r) => r.id === id);
    if (idx < 0) throw new Error('記録が見つかりません');
    const res = validateRun(input, { today: this.today() });
    if (!res.ok) throw new ValidationError(res.errors);
    this.state.runs[idx] = { ...this.state.runs[idx], ...res.value, updatedAt: new Date().toISOString() };
    this.sortRuns();
    this.persist();
    return this.state.runs[idx];
  }

  deleteRun(id) {
    this.state.runs = this.state.runs.filter((r) => r.id !== id);
    this.persist();
  }

  sortRuns() {
    this.state.runs.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.createdAt < b.createdAt ? -1 : 1)));
  }

  // ---------- トレーニング計画 ----------
  buildPlan(startDate) {
    const s = this.state.settings;
    return generatePlan({ startDate, raceDate: s.race.date, racePaceSec: this.racePaceSec(), weekdays: s.training.weekdays });
  }

  regeneratePlan() {
    const today = this.today();
    const generated = this.buildPlan(weekStart(today));
    this.state.planSessions = mergeRegeneratedPlan(this.state.planSessions, generated, today);
    this.state.meta.planGeneratedAt = today;
    this.persist();
  }

  findSession(id) {
    return this.state.planSessions.find((s) => s.id === id) || null;
  }

  upsertSession(id, input) {
    const res = validatePlanSession(input);
    if (!res.ok) throw new ValidationError(res.errors);
    if (id) {
      const s = this.findSession(id);
      if (!s) throw new Error('予定が見つかりません');
      Object.assign(s, res.value, { edited: true, adjustment: null });
    } else {
      this.state.planSessions.push({ id: newId(), ...res.value, paceRange: null, generated: false, edited: true, status: null, skipReason: null, skipNote: '', adjustment: null });
    }
    this.state.planSessions.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    this.persist();
  }

  deleteSession(id) {
    this.state.planSessions = this.state.planSessions.filter((s) => s.id !== id);
    this.persist();
  }

  markSessionDone(id) {
    const s = this.findSession(id);
    if (!s) return;
    s.status = 'done'; s.skipReason = null; s.skipNote = '';
    this.persist();
  }

  skipSession(id, { reason, note }) {
    const res = validateSkip({ reason, note });
    if (!res.ok) throw new ValidationError(res.errors);
    const s = this.findSession(id);
    if (!s) return;
    s.status = 'skipped'; s.skipReason = res.value.reason; s.skipNote = res.value.note;
    this.persist();
  }

  clearSessionStatus(id) {
    const s = this.findSession(id);
    if (!s) return;
    s.status = null; s.skipReason = null; s.skipNote = '';
    this.persist();
  }

  applyAdjustment(id, adjustment) {
    const s = this.findSession(id);
    if (!s || !adjustment) return;
    s.adjustment = { applied: true, to: adjustment.to, reason: adjustment.reason, appliedAt: this.today() };
    this.persist();
  }

  revertAdjustment(id) {
    const s = this.findSession(id);
    if (!s) return;
    s.adjustment = null;
    this.persist();
  }

  // ---------- 設定 ----------
  updateSettings(patch) {
    const s = this.state.settings;
    const raceChanged = patch.race && (patch.race.date !== s.race.date || patch.race.targetTimeSec !== s.race.targetTimeSec);
    if (patch.race) Object.assign(s.race, patch.race);
    if (patch.body) Object.assign(s.body, patch.body);
    if (patch.nutrition) Object.assign(s.nutrition, patch.nutrition);
    this.persist();
    return { raceChanged };
  }

  setWeightPlan(milestones, source = 'custom') {
    const res = validateMilestones(milestones);
    if (!res.ok) throw new ValidationError(res.errors);
    this.state.settings.weightPlan.milestones = res.value;
    this.state.settings.weightPlan.source = source;
    this.persist();
  }

  // ---------- バックアップ ----------
  exportJSON() {
    return JSON.stringify({ ...this.state, exportedAt: new Date().toISOString() }, null, 2);
  }

  importJSON(text) {
    const state = parseImport(text, this.today());
    this.storage.setItem(`condition-tracker-before-import-${Date.now()}`, JSON.stringify(this.state));
    this.state = state;
    this.persist();
  }
}
