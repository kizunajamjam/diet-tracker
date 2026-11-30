// ブラウザでの動作確認（Playwright）
// 使い方: CHART_JS=/path/to/chart.umd.js node tests/e2e/smoke.mjs [screenshotDir]
// CHART_JS を指定すると CDN の代わりにローカルの Chart.js を使う（オフライン環境用）。
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const SHOTS = process.argv[2];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = p.endsWith('/') ? path.join(p, 'index.html') : p;
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
page.on('dialog', (d) => d.accept());

if (process.env.CHART_JS) {
  await page.route('https://cdn.jsdelivr.net/**', (r) => r.fulfill({ path: process.env.CHART_JS, contentType: 'text/javascript' }));
  // ローカル版は SRI ハッシュが異なるため、テスト時のみ integrity を外す
  await page.route(`${base}/index.html*`, async (r) => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\s+integrity="[^"]+"/, '');
    r.fulfill({ body: html, contentType: 'text/html' });
  });
}

const V1 = {
  '2026-05-25': { weight: 71.0, tasks: { soup: '○', run: '△' } },
  '2026-06-20': { weight: 66.4, tasks: { soup: '○' } },
  '2026-11-24': { weight: 70.6, tasks: {} },
  '2026-11-26': { weight: 70.3, tasks: {} },
  '2026-11-28': { weight: 70.2, tasks: {} },
  '2026-11-30': { weight: 69.9, tasks: {} },
};
const url = (hash, today = '2026-12-01') => `${base}/index.html?today=${today}#${hash}`;
const shot = async (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });

// 1) 旧データを入れた状態で起動 → 移行
await page.goto(url('home'));
await page.evaluate((v1) => { localStorage.clear(); localStorage.setItem('diet-tracker-v1', JSON.stringify(v1)); }, V1);
await page.reload();
await page.waitForSelector('text=今日のトレーニング');
assert.equal(await page.textContent('#hbadge'), '大会まで 61日');
const migrated = await page.evaluate(() => JSON.parse(localStorage.getItem('condition-tracker')));
assert.equal(Object.keys(migrated.weights).length, 6, '体重6件が移行される');
assert.equal(await page.evaluate(() => localStorage.getItem('diet-tracker-v1')), JSON.stringify(V1), 'v1 は変更されない');
assert.ok(migrated.planSessions.length > 30, '練習計画が生成される');
await page.waitForSelector('.card.hero >> text=閾値走'); // 12/1(火) はポイント練習（基礎期は閾値走）
await shot('01-home');

// 2) クイック体重入力（不正値 → エラー、正しい値 → 保存）
await page.fill('[data-form="quick-weight"] input', '999');
await page.click('[data-form="quick-weight"] button');
await page.waitForSelector('text=30〜250kg');
await page.fill('[data-form="quick-weight"] input', '69.7');
await page.click('[data-form="quick-weight"] button');
await page.waitForFunction(() => JSON.parse(localStorage.getItem('condition-tracker')).weights['2026-12-01']?.weight === 69.7);

// 3) 今日の予定を完了として記録
await page.click('text=✓ 完了を記録');
await page.waitForSelector('.sheet');
await page.fill('[name="dm"]', '42');
await page.fill('[name="ds"]', '30');
assert.equal(await page.textContent('[data-pace]'), '5:19'); // 予定距離 8km が初期値
await page.click('[data-seg="rpe"] button[data-v="8"]');
await page.click('[data-seg="fatigue"] button[data-v="3"]');
await shot('02-run-form');
await page.click('.sheet button[type="submit"]');
await page.waitForSelector('.sheet', { state: 'detached' });
await page.waitForSelector('text=完了');
const s1 = await page.evaluate(() => JSON.parse(localStorage.getItem('condition-tracker')));
assert.equal(s1.runs.length, 1);
assert.equal(s1.runs[0].distanceKm, 8);
assert.equal(s1.runs[0].durationSec, 2550);

// 4) 痛みのある記録 → 休養推奨と調整案
await page.goto(url('home', '2026-12-02'));
await page.click('text=✓ 完了を記録');
await page.fill('[name="dm"]', '40');
await page.click('[data-seg="painLevel"] button[data-v="2"]');
await page.selectOption('[name="painLocation"]', 'knee');
await page.click('.sheet button[type="submit"]');
await page.waitForSelector('.sheet', { state: 'detached' });
await page.goto(url('home', '2026-12-03'));
await page.waitForSelector('text=休養推奨');
await shot('03-home-caution');

// 5) 各タブがエラーなく表示される
for (const tab of ['weight', 'runs', 'plan', 'settings']) {
  await page.goto(url(tab, '2026-12-03'));
  await page.waitForSelector('main section > *');
  await shot(`04-${tab}`);
}
await page.goto(url('weight', '2026-12-03'));
await page.waitForSelector('text=速すぎ'); // 希望計画（1か月 -4.5kg）への警告
await page.click('text=この計画に切り替える');
await page.waitForSelector('text=安全ペースの計画');

// 6) 計画: カレンダー表示と中止理由の記録
await page.goto(url('plan', '2026-12-05'));
await page.click('[data-seg="view"] button[data-v="month"]');
await page.waitForSelector('.cal-grid');
await shot('05-calendar');
await page.click('[data-seg="view"] button[data-v="week"]');
await page.locator('[data-act="skip"]').first().click();
await page.click('[data-seg="reason"] button[data-v="fatigue"]');
await page.click('.sheet button[type="submit"]');
await page.waitForSelector('text=理由: 疲労');

// 7) 体重の編集・削除
await page.goto(url('weight', '2026-12-03'));
await page.click('[data-act="edit"][data-date="2026-11-30"]');
await page.click('.sheet [data-act="delete"]');
await page.waitForFunction(() => !JSON.parse(localStorage.getItem('condition-tracker')).weights['2026-11-30']);

await browser.close();
server.close();
if (errors.length) { console.error('Console errors:\n' + errors.join('\n')); process.exit(1); }
console.log('e2e smoke: OK');
