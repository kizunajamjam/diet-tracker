import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadState, migrate, parseImport, V1_KEY, STATE_KEY, SCHEMA_VERSION } from '../js/data/storage.js';
import { Repo } from '../js/data/repo.js';

class MemStorage {
  constructor(init = {}) { this.m = new Map(Object.entries(init)); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

const V1 = {
  '2026-05-25': { weight: 71.0, tasks: { soup: '○', run: '△' } },
  '2026-05-26': { weight: 70.4, tasks: {} },
  '2026-05-27': { weight: null, tasks: { soup: '×' } },
};

test('v1 → 最新スキーマ: 体重を移行し、v1 は変更しない', () => {
  const raw = JSON.stringify(V1);
  const st = new MemStorage({ [V1_KEY]: raw });
  const state = loadState(st, '2026-11-30');
  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(Object.keys(state.weights).sort(), ['2026-05-25', '2026-05-26']);
  assert.equal(state.weights['2026-05-26'].weight, 70.4);
  assert.deepEqual(state.legacy.tasks['2026-05-25'], { soup: '○', run: '△' });
  assert.equal(st.getItem(V1_KEY), raw, 'v1 データは書き換えない');
  assert.ok(st.getItem(STATE_KEY));
  assert.ok(Array.isArray(state.meals));
});

test('移行は冪等（2回目は変更なし）', () => {
  const st = new MemStorage({ [V1_KEY]: JSON.stringify(V1) });
  const s1 = loadState(st, '2026-11-30');
  const { state: s2, changed } = migrate({ v1: V1, current: s1 }, '2026-12-01');
  assert.equal(changed, false);
  assert.deepEqual(s2, s1);
});

test('減量計画の初期値: 直近14日に記録がなければ既定 70kg から希望値', () => {
  const st = new MemStorage({ [V1_KEY]: JSON.stringify(V1) });
  const s = loadState(st, '2026-11-30');
  assert.deepEqual(s.settings.weightPlan.milestones.map((m) => m.weight), [70, 65.5, 64.5]);
});

test('v2 → v3 移行で不足キーを補完し、バックアップを残す', () => {
  const v2 = { schemaVersion: 2, settings: { race: { date: '2027-01-31', targetTimeSec: 5400, distanceKm: 21.0975, name: 'x' } }, weights: { '2026-11-01': { weight: 70 } }, runs: [], planSessions: [], meta: {} };
  const st = new MemStorage({ [STATE_KEY]: JSON.stringify(v2) });
  const s = loadState(st, '2026-11-30');
  assert.equal(s.schemaVersion, 3);
  assert.equal(s.settings.body.heightCm, 169);
  assert.ok(st.getItem(`${STATE_KEY}-backup-v2`));
});

test('新しすぎるスキーマは拒否', () => {
  assert.throws(() => migrate({ current: { schemaVersion: 99 } }, '2026-11-30'));
});

test('壊れた JSON は退避して既存 v1 から復元', () => {
  const st = new MemStorage({ [STATE_KEY]: '{broken', [V1_KEY]: JSON.stringify(V1) });
  const s = loadState(st, '2026-11-30');
  assert.equal(Object.keys(s.weights).length, 2);
  assert.ok([...st.m.keys()].some((k) => k.startsWith(`${STATE_KEY}-corrupt-`)));
});

test('parseImport: 不正データは拒否、v1 形式も受け付ける', () => {
  assert.throws(() => parseImport('nope', '2026-11-30'));
  assert.throws(() => parseImport(JSON.stringify({ schemaVersion: 3, weights: {} }), '2026-11-30'));
  const s = parseImport(JSON.stringify(V1), '2026-11-30');
  assert.equal(Object.keys(s.weights).length, 2);
});

test('Repo: 初回に練習計画を生成し、CRUD とバリデーションが動く', () => {
  const st = new MemStorage({ [V1_KEY]: JSON.stringify(V1) });
  const repo = new Repo(st, () => '2026-11-30');
  assert.ok(repo.state.planSessions.length > 30);
  repo.upsertWeight('2026-11-30', '69.84');
  assert.equal(repo.state.weights['2026-11-30'].weight, 69.8);
  assert.throws(() => repo.upsertWeight('2026-12-01', 70), /未来/);
  assert.throws(() => repo.upsertWeight('2026-11-30', 500));
  const r = repo.addRun({ date: '2026-11-30', type: 'easy', distanceKm: '8', durationSec: 2700, rpe: 4, fatigue: 2, painLevel: 0 });
  assert.equal(repo.state.runs.length, 1);
  repo.updateRun(r.id, { ...r, distanceKm: 9 });
  assert.equal(repo.state.runs[0].distanceKm, 9);
  assert.throws(() => repo.addRun({ date: '2026-11-30', type: 'easy', distanceKm: 10, durationSec: 600 }), /速すぎ/);
  repo.deleteRun(r.id);
  assert.equal(repo.state.runs.length, 0);
  // 再読み込みしても保持される
  const repo2 = new Repo(st, () => '2026-11-30');
  assert.equal(repo2.state.weights['2026-11-30'].weight, 69.8);
  assert.equal(repo2.state.planSessions.length, repo.state.planSessions.length);
});

test('Repo: 予定のスキップ・調整・再生成', () => {
  const repo = new Repo(new MemStorage(), () => '2026-11-30');
  const s = repo.state.planSessions.find((x) => x.date === '2026-12-01');
  repo.skipSession(s.id, { reason: 'pain', note: '膝' });
  assert.equal(repo.findSession(s.id).status, 'skipped');
  assert.throws(() => repo.skipSession(s.id, { reason: 'xxx' }));
  const s2 = repo.state.planSessions.find((x) => x.date === '2026-12-02');
  repo.applyAdjustment(s2.id, { to: { type: 'rest', distanceKm: 0 }, reason: 'test' });
  assert.equal(repo.findSession(s2.id).adjustment.applied, true);
  repo.regeneratePlan();
  assert.ok(repo.findSession(s.id), 'スキップ済みは保持');
});
