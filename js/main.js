// エントリーポイント：リポジトリの生成とタブ（ハッシュ）ルーティング
import { Repo } from './data/repo.js';
import { todayStr, diffDays } from './core/date.js';
import { renderDashboard } from './ui/dashboard.js';
import { renderWeight } from './ui/weight.js';
import { renderRunning } from './ui/running.js';
import { renderPlan } from './ui/plan.js';
import { renderSettings } from './ui/settings.js';
import { destroyAll } from './ui/charts.js';
import { closeSheet, esc } from './ui/dom.js';

const VIEWS = {
  home: renderDashboard,
  weight: renderWeight,
  runs: renderRunning,
  plan: renderPlan,
  settings: renderSettings,
};

// テスト用に日付を固定できる（?today=YYYY-MM-DD）
const fixedToday = new URLSearchParams(location.search).get('today');
const today = () => (fixedToday && /^\d{4}-\d{2}-\d{2}$/.test(fixedToday) ? fixedToday : todayStr());

function currentTab() {
  const t = location.hash.replace('#', '');
  return VIEWS[t] ? t : 'home';
}

function render(ctx) {
  const tab = currentTab();
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  destroyAll();
  // 画面ごとに新しい要素を作り直し、イベントリスナーの重複登録を防ぐ
  const main = document.getElementById('view');
  const section = document.createElement('section');
  main.replaceChildren(section);
  VIEWS[tab](section, ctx);
  const s = ctx.repo.settings.race;
  const d = diffDays(ctx.today(), s.date);
  document.getElementById('hbadge').textContent = d > 0 ? `大会まで ${d}日` : d === 0 ? '大会当日' : '大会終了';
}

function start() {
  let repo;
  try {
    repo = new Repo(window.localStorage, today);
  } catch (e) {
    console.error(e);
    document.getElementById('view').innerHTML = `<div class="fatal"><strong>データを読み込めませんでした。</strong><br>${esc(e.message)}<br>データは削除していません。</div>`;
    return;
  }
  const ctx = { repo, today };
  repo.subscribe(() => render(ctx));
  window.addEventListener('hashchange', () => { closeSheet(); render(ctx); window.scrollTo(0, 0); });
  // 日付が変わったら（朝アプリを開き直したとき等）再描画
  let lastDay = today();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && today() !== lastDay) { lastDay = today(); render(ctx); }
  });
  render(ctx);
}

start();
