/**
 * Visual + feature smoke test for the v2 batch:
 * HUD (money/speedo/minimap/no-stars), sand overlap, desert roads & potholes,
 * the two new toll plazas, 12-car AI fleet, demolish→cash + faah sound.
 *
 * Usage: node tools/smoke/visual-v2.mjs   (dev server must be on :5173)
 */
import { chromium } from 'playwright-core';

const EXE =
  process.env.CHROME_PATH ||
  `${process.env.LOCALAPPDATA}/ms-playwright/chromium-1228/chrome-win64/chrome.exe`;
const URL = process.env.GAME_URL || 'http://localhost:5173';

const errors = [];
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const browser = await chromium.launch({
  executablePath: EXE,
  headless: true,
  args: [
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--no-sandbox',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`CONSOLE: ${m.text()}`);
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.fill('#player-name', 'V2Check');
  await page.selectOption('#lobby-fx-select', 'balanced');
  await page.click('#join-btn', { noWaitAfter: true });
  await page.waitForSelector('#hud:not([hidden])', { timeout: 240000 });
  await page.waitForTimeout(4000);

  // --- HUD checks at spawn ---
  const hud = await page.evaluate(() => ({
    money: document.getElementById('hud-money')?.textContent,
    stars: document.querySelectorAll('.gta-star').length,
    sbBtn: !!document.getElementById('hud-sb-btn'),
    aiCount: window.__game.aiTraffic?.length,
    tollCount: window.__game.landmarks?.tollPositions?.length,
    speedoWidth: document.querySelector('.speedo-card')?.getBoundingClientRect().width,
  }));
  check('money pill shows ₹500', hud.money === '₹500', hud.money);
  check('wanted stars removed', hud.stars === 0, `stars=${hud.stars}`);
  check('AI fleet = 12 cars', hud.aiCount === 12, `ai=${hud.aiCount}`);
  check('3 toll plazas', hud.tollCount === 3, `tolls=${hud.tollCount}`);
  check('soundboard button present', hud.sbBtn === true);
  await page.screenshot({ path: 'tools/smoke/shots/v2-hud.png' });

  // --- Demolish → cash + faah ---
  const before = await page.evaluate(() => {
    const g = window.__game;
    const d = g.world.destructibles.find((x) => !x.destroyed && !/tree/i.test(x.name)) ||
      g.landmarks.destructibles.find((x) => !x.destroyed && !/tree/i.test(x.name));
    if (!d) return null;
    const moneyBefore = g.money;
    g.demolishStructure(d.id, true);
    return { id: d.id, moneyBefore, moneyAfter: g.money };
  });
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => ({
    money: window.__game.money,
    pill: document.getElementById('hud-money')?.textContent,
    faah: window.__game.sound.isClipPlaying('faah'),
  }));
  check(
    'demolish earns cash',
    before && before.moneyAfter > before.moneyBefore,
    `${before?.id}: ${before?.moneyBefore} → ${before?.moneyAfter} (now ${after.money}, pill=${after.pill})`,
  );
  check('demolish plays faah', after.faah === true, `faah=${after.faah}`);

  // --- Desert: sand, new highway, potholes ---
  await page.evaluate(() => window.__game.player.teleport(0, 3, -290));
  await page.waitForTimeout(3500);
  await page.screenshot({ path: 'tools/smoke/shots/v2-desert-highway.png' });

  await page.evaluate(() => window.__game.player.teleport(-240, 3, -270));
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'tools/smoke/shots/v2-west-link.png' });

  // --- New toll plazas ---
  await page.evaluate(() => window.__game.player.teleport(60, 3, 168));
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'tools/smoke/shots/v2-toll-south.png' });

  await page.evaluate(() => window.__game.player.teleport(240, 3, -348));
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'tools/smoke/shots/v2-toll-heritage.png' });

  // --- AI traffic visible on the road? sample positions ---
  const ai = await page.evaluate(() =>
    window.__game.aiTraffic.slice(0, 4).map((a) => ({
      x: Math.round(a.mesh.group.position.x),
      z: Math.round(a.mesh.group.position.z),
      speed: Math.round(a.speed),
    })),
  );
  check('AI cars moving', ai.every((a) => a.speed > 0), JSON.stringify(ai));

  // --- Soundboard panel opens over teleport bar ---
  await page.evaluate(() => document.getElementById('hud-sb-btn')?.click());
  await page.waitForTimeout(400);
  const sb = await page.evaluate(() => ({
    open: !document.getElementById('sb-panel').hidden,
    tpHidden: getComputedStyle(document.querySelector('.gta-teleport-bar')).display === 'none',
  }));
  check('soundboard opens', sb.open);
  check('teleport bar hides while panel open', sb.tpHidden);
  await page.screenshot({ path: 'tools/smoke/shots/v2-soundboard.png' });
} finally {
  await browser.close();
}

check('no page errors', errors.length === 0, errors.slice(0, 4).join(' | '));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
console.log(failed.length ? 'VISUAL-V2: FAIL' : 'VISUAL-V2: PASS');
if (failed.length) process.exitCode = 1;
