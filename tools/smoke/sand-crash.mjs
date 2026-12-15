/**
 * Headless smoke test: joins the world, teleports through every Thar Desert
 * zone, and reports any page errors / console errors plus a rough FPS sample.
 *
 * Usage: node tools/smoke/sand-crash.mjs   (dev server must be on :5173)
 */
import { chromium } from 'playwright-core';

const EXE =
  process.env.CHROME_PATH ||
  `${process.env.LOCALAPPDATA}/ms-playwright/chromium-1228/chrome-win64/chrome.exe`;
const URL = process.env.GAME_URL || 'http://localhost:5173';

const DESERT_STOPS = [
  ['north-desert', 0, 4, -266],
  ['fort-gate-west', -90, 4, -246],
  ['west-desert', -289, 4, 8],
  ['haveli-sw', -255, 4, 262],
  ['south-desert', -104, 4, 267],
  ['east-desert', 266, 4, 64],
  ['dune-nw', -315, 6, -310],
  ['back-city', 0, 4, 48],
];

const errors = [];
const warnings = [];

function attachDiagnostics(page) {
  page.on('pageerror', (err) => {
    errors.push(`PAGEERROR: ${err.message}\n${err.stack || ''}`);
  });
  page.on('console', (msg) => {
    const type = msg.type();
    if (type === 'error') errors.push(`CONSOLE: ${msg.text()}`);
    else if (type === 'warning') warnings.push(msg.text());
  });
}

async function sampleFps(page) {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        let frames = 0;
        const start = performance.now();
        const tick = () => {
          frames++;
          const elapsed = performance.now() - start;
          if (elapsed >= 2000) {
            resolve(Math.round((frames * 1000) / elapsed));
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

const browser = await chromium.launch({
  executablePath: EXE,
  headless: true,
  args: [
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--disable-gpu-sandbox',
    '--no-sandbox',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  attachDiagnostics(page);

  console.log(`[smoke] navigating to ${URL}`);
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

  await page.fill('#player-name', 'SmokeBot');
  await page.selectOption('#lobby-fx-select', 'performance');
  console.log('[smoke] joining world...');
  await page.click('#join-btn');

  await page.waitForSelector('#hud:not([hidden])', { timeout: 180000 });
  console.log('[smoke] world loaded');
  await page.waitForTimeout(3000);

  const hasHook = await page.evaluate(() => Boolean(window.__game));
  console.log(`[smoke] debug hook present: ${hasHook}`);

  const fps = await sampleFps(page);
  console.log(`[smoke] FPS at spawn: ${fps}`);

  for (const [name, x, y, z] of DESERT_STOPS) {
    if (errors.length) break;
    await page.evaluate(
      ([tx, ty, tz]) => {
        const g = window.__game;
        if (!g) throw new Error('no __game hook');
        g.player.teleport(tx, ty, tz);
      },
      [x, y, z],
    );
    await page.waitForTimeout(2500);
    const shot = await page.screenshot({ path: `tools/smoke/shots/${name}.png` });
    console.log(
      `[smoke] stop=${name} errors=${errors.length} shot=${shot.length}B`,
    );
  }

  const fpsEnd = await sampleFps(page);
  console.log(`[smoke] FPS after tour: ${fpsEnd}`);
} finally {
  await browser.close();
}

if (warnings.length) {
  console.log(`\n[smoke] ${warnings.length} console warning(s):`);
  for (const w of warnings.slice(0, 10)) console.log(`  WARN ${w}`);
}
if (errors.length) {
  console.log(`\n[smoke] FAILED — ${errors.length} error(s):`);
  for (const e of errors) console.log(`  ${e}\n`);
  process.exitCode = 1;
} else {
  console.log('\n[smoke] OK — no page/console errors');
}
