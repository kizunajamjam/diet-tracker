// 設定・データ管理画面
import { esc, showErrors, toast, fmtKg } from './dom.js';
import { validateSettings } from '../core/validation.js';
import { parseDuration, fmtDuration, fmtPace } from '../core/running.js';
import { evaluatePlan, RATE_LEVELS } from '../core/weight.js';
import { formatYMD } from '../core/date.js';
import { ValidationError } from '../data/repo.js';
import { SCHEMA_VERSION, V1_KEY } from '../data/storage.js';

const LEGACY_ICONS = { soup: '🍲', run: '🏃', water: '💧', whey: '🥛', meal: '🥗', eaa: '⚡', soy: '🌱', train: '💪', salt: '🚫' };

export function renderSettings(root, ctx) {
  const st = ctx.repo.state;
  const s = st.settings;
  const ms = s.weightPlan.milestones;
  const ev = evaluatePlan(ms, { targetWeight: s.body.targetWeight });
  root.innerHTML = `
    <form class="card" data-form="settings" novalidate>
      <div class="card-title">大会・目標</div>
      <div class="field"><label>大会日</label><input type="date" name="raceDate" value="${esc(s.race.date)}"><div class="err" data-err="raceDate"></div></div>
      <div class="field"><label>目標タイム（時:分:秒）</label><input type="text" name="targetTime" inputmode="numeric" value="${esc(fmtDuration(s.race.targetTimeSec))}"><div class="err" data-err="targetTimeSec"></div>
        <div class="xsmall muted" data-pace>目標ペース ${fmtPace(s.race.targetTimeSec / s.race.distanceKm)}/km</div></div>
      <div class="inline-fields">
        <div class="field"><label>身長 (cm)</label><input type="number" name="heightCm" inputmode="decimal" value="${esc(s.body.heightCm)}"><div class="err" data-err="heightCm"></div></div>
        <div class="field"><label>最終目標体重 (kg)</label><input type="number" name="targetWeight" inputmode="decimal" step="0.1" value="${esc(s.body.targetWeight)}"><div class="err" data-err="targetWeight"></div></div>
      </div>
      <div class="field"><label>1日の目標カロリー赤字 (kcal)</label><input type="number" name="deficitKcal" inputmode="numeric" step="50" value="${esc(s.nutrition.deficitKcal)}"><div class="err" data-err="deficitKcal"></div>
        <div class="xsmall muted">目安 300〜500kcal。糖質の下限は練習内容に応じて自動で確保します。</div></div>
      <button class="btn btn-primary btn-block" type="submit">保存</button>
    </form>

    <div class="card" data-form="plan">
      <div class="card-title">減量計画（マイルストーン）</div>
      <div data-rows>${ms.map((m, i) => msRow(m, i)).join('')}</div>
      <div class="err small" data-err="milestones" style="color:var(--red)"></div>
      <div class="row mt8"><button class="btn btn-ghost btn-sm" data-act="add-ms">＋ 行を追加</button><span class="grow"></span><button class="btn btn-primary btn-sm" data-act="save-ms">計画を保存</button></div>
      ${ev.segments.map((g) => `<div class="xsmall mt4">${esc(formatYMD(g.from))}〜: 週 ${g.kgPerWeek}kg（${g.pctPerWeek}%）<span class="chip tone-${RATE_LEVELS[g.level].tone}">${RATE_LEVELS[g.level].label}</span></div>`).join('')}
      <div class="xsmall muted mt8">体重の 0.5〜0.8%/週 が走力を保ちやすい推奨範囲、1%/週 を超えると警告します。</div>
    </div>

    <div class="card">
      <div class="card-title">データのバックアップ</div>
      <div class="small mb8">データはこの端末のブラウザに保存されています。機種変更やブラウザのデータ削除に備えて、定期的に書き出してください。</div>
      <div class="btn-row"><button class="btn btn-ghost" data-act="export">書き出し（JSON）</button>
        <label class="btn btn-ghost center" style="display:flex;align-items:center;justify-content:center">読み込み<input type="file" accept="application/json,.json" data-act="import" hidden></label></div>
      <div class="xsmall muted mt8">体重 ${Object.keys(st.weights).length}件 · ラン ${st.runs.length}件 · 予定 ${st.planSessions.length}件 · データ形式 v${SCHEMA_VERSION}</div>
    </div>

    ${legacyCard(st)}
  `;
  bind(root, ctx);
}

function msRow(m, i) {
  return `<div class="inline-fields mb8" data-ms="${i}">
    <input type="date" name="msDate" value="${esc(m.date)}" aria-label="日付">
    <input type="number" name="msWeight" inputmode="decimal" step="0.1" value="${esc(fmtKg(m.weight))}" aria-label="体重">
    <button class="icon-btn" data-act="del-ms" style="flex:0" aria-label="削除">✕</button></div>`;
}

function legacyCard(st) {
  const tasks = st.legacy?.tasks ?? {};
  const dates = Object.keys(tasks).sort();
  if (!st.legacy) return '';
  return `<div class="card">
    <div class="card-title">以前のプランの記録</div>
    <div class="small">${esc(st.legacy.plan ?? '')}の体重記録は、すべて体重画面に引き継いでいます。元データ（${esc(V1_KEY)}）も変更せずに保存しています。</div>
    ${dates.length ? `<details class="more mt8"><summary>タスク記録を見る（${dates.length}日分）</summary>
      <table class="tbl mt8"><tbody>${dates.map((d) => `<tr><td>${esc(formatYMD(d))}</td><td>${st.weights[d] ? `${fmtKg(st.weights[d].weight)}kg` : ''}</td>
        <td>${Object.entries(tasks[d]).filter(([, v]) => v).map(([k, v]) => `${LEGACY_ICONS[k] ?? esc(k)}${esc(v)}`).join(' ')}</td></tr>`).join('')}</tbody></table></details>` : ''}
  </div>`;
}

function bind(root, ctx) {
  const form = root.querySelector('[data-form="settings"]');
  form.targetTime.addEventListener('input', () => {
    const t = parseDuration(form.targetTime.value);
    root.querySelector('[data-pace]').textContent = t ? `目標ペース ${fmtPace(t / ctx.repo.settings.race.distanceKm)}/km` : '形式: 1:29:59';
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const res = validateSettings({
      raceDate: form.raceDate.value, targetTimeSec: parseDuration(form.targetTime.value),
      heightCm: form.heightCm.value, targetWeight: form.targetWeight.value, deficitKcal: form.deficitKcal.value,
    });
    showErrors(form, res.errors);
    if (!res.ok) { toast(Object.values(res.errors)[0], 'error'); return; }
    const v = res.value;
    const { raceChanged } = ctx.repo.updateSettings({
      race: { date: v.raceDate, targetTimeSec: v.targetTimeSec },
      body: { heightCm: v.heightCm, targetWeight: v.targetWeight },
      nutrition: { deficitKcal: v.deficitKcal },
    });
    toast('設定を保存しました');
    if (raceChanged && confirm('大会日または目標タイムが変わりました。練習計画（未着手分）を作り直しますか？')) ctx.repo.regeneratePlan();
  });

  const planBox = root.querySelector('[data-form="plan"]');
  const rows = planBox.querySelector('[data-rows]');
  planBox.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'add-ms') {
      const last = [...rows.querySelectorAll('[data-ms]')].at(-1);
      rows.insertAdjacentHTML('beforeend', msRow({ date: last?.querySelector('[name="msDate"]').value ?? '', weight: Number(last?.querySelector('[name="msWeight"]').value) || null }, rows.children.length));
    } else if (act === 'del-ms') {
      e.target.closest('[data-ms]').remove();
    } else if (act === 'save-ms') {
      const ms = [...rows.querySelectorAll('[data-ms]')].map((r) => ({ date: r.querySelector('[name="msDate"]').value, weight: r.querySelector('[name="msWeight"]').value }));
      try { ctx.repo.setWeightPlan(ms, 'custom'); toast('減量計画を保存しました'); } catch (err) {
        planBox.querySelector('[data-err="milestones"]').textContent = err instanceof ValidationError ? err.message : '保存に失敗しました';
      }
    }
  });

  root.querySelector('[data-act="export"]').addEventListener('click', () => {
    const blob = new Blob([ctx.repo.exportJSON()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `condition-tracker-${ctx.today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  root.querySelector('[data-act="import"]').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!confirm('現在のデータを読み込んだデータで置き換えます（現在のデータは端末内に退避されます）。よろしいですか？')) return;
    try { ctx.repo.importJSON(await file.text()); toast('読み込みました'); } catch (err) { toast(err.message, 'error'); }
  });
}
