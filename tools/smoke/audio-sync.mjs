/**
 * Consolidated smoke test:
 *  1. Soundboard UI on client A (panel, play, stop)
 *  2. Room-synced sfx: A plays/stops → B receives the event
 *  3. Room-synced gunshot: A fires → B receives the shot event
 *  4. Remote interpolation: A teleports far → B's remote tracks within tolerance
 *  5. Zero page errors on both clients
 *
 * Client B joins first and is parked (rAF frozen) while A builds, so the two
 * software-rendered worlds never fight for CPU during a world build.
 *
 * Usage: node tools/smoke/audio-sync.mjs   (dev server must be on :5173)
 */
import { chromium } from 'playwright-core';

const EXE =
  process.env.CHROME_PATH ||
  `${process.env.LOCALAPPDATA}/ms-playwright/chromium-1228/chrome-win64/chrome.exe`;
const URL = process.env.GAME_URL || 'http://localhost:5173';
const ROOM = `aud-${Date.now().toString(36)}`;

const errors = { a: [], b: [] };
const results = [];

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function watch(page, tag) {
  page.on('pageerror', (e) => errors[tag].push(`PAGEERROR: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors[tag].push(`CONSOLE: ${m.text()}`);
  });
}

async function join(page, name) {
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.fill('#player-name', name);
  await page.fill('#room-code', ROOM);
  await page.selectOption('#lobby-fx-select', 'performance');
  await page.click('#join-btn', { noWaitAfter: true });
  await page.waitForSelector('#hud:not([hidden])', { timeout: 240000 });
  await page.waitForTimeout(1500);
}

async function setPaused(page, paused) {
  await page.evaluate((p) => {
    const w = window;
    if (p) {
      if (w.__parked) return;
      w.__parked = true;
      w.__savedRaf = window.requestAnimationFrame.bind(window);
      w.__pendingCbs = [];
      window.requestAnimationFrame = (cb) => {
        w.__pendingCbs.push(cb);
        return w.__pendingCbs.length;
      };
    } else {
      if (!w.__parked) return;
      w.__parked = false;
      window.requestAnimationFrame = w.__savedRaf;
      const cbs = w.__pendingCbs || [];
      w.__pendingCbs = [];
      for (const cb of cbs) w.__savedRaf(cb);
    }
  }, paused);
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
  // --- B (watcher) joins first, then parks so A can build alone ---
  const b = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  watch(b, 'b');
  console.log('[aud] joining B (watcher)...');
  await join(b, 'Bravo');
  await setPaused(b, true);

  const a = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  watch(a, 'a');
  console.log('[aud] B parked. joining A...');
  await join(a, 'Alpha');
  console.log('[aud] A in. resuming B.');
  await setPaused(b, false);
  await b.waitForTimeout(2000);

  // --- 1. Soundboard UI on A ---
  // Programmatic clicks: the software renderer takes seconds per frame and the
  // FPS counter reflows the top bar every frame, so Playwright's "stable
  // element" check can never pass. The --autoplay-policy flag removes the need
  // for a trusted gesture to start the AudioContext.
  const uiClick = (page, id) => page.evaluate((sel) => document.getElementById(sel)?.click(), id);

  await uiClick(a, 'hud-sb-btn');
  const panelVisible = await a.evaluate(() => !document.getElementById('sb-panel').hidden);
  check('soundboard panel opens', panelVisible);

  await uiClick(a, 'sb-play-faah');
  await a.waitForTimeout(1200);
  const playingAfterPlay = await a.evaluate(() => window.__game.sound.isClipPlaying('faah'));
  check('clip plays locally', playingAfterPlay === true);

  await uiClick(a, 'sb-stop-faah');
  const playingAfterStop = await a.evaluate(() => window.__game.sound.isClipPlaying('faah'));
  check('clip stops locally', playingAfterStop === false);

  // --- 2. Room sync: hook B's callbacks before A triggers them ---
  await b.evaluate(() => {
    const mp = window.__game.mp;
    window.__sfxLog = [];
    window.__shotLog = [];
    const sfx = mp.onSfxCallback;
    mp.onSfxCallback = (...args) => {
      window.__sfxLog.push(args);
      if (sfx) sfx(...args);
    };
    const shot = mp.onShotCallback;
    mp.onShotCallback = (...args) => {
      window.__shotLog.push(args);
      if (shot) shot(...args);
    };
  });

  // Software rendering blocks B's main thread for seconds per frame, so poll
  // for sync conditions instead of trusting fixed waits (generous timeouts:
  // SwiftShader can sit at ~1fps while both worlds render).
  const poll = async (page, fn, timeoutMs = 30000) => {
    const start = Date.now();
    let last;
    while (Date.now() - start < timeoutMs) {
      last = await page.evaluate(fn);
      if (last) return last;
      await page.waitForTimeout(500);
    }
    return last;
  };

  await uiClick(a, 'sb-play-gop');
  const gotPlay = await poll(b, () =>
    (window.__sfxLog || []).some((e) => e[0] === 'gop' && e[1] === 'play'),
  );
  check('play syncs to B', Boolean(gotPlay), JSON.stringify(await b.evaluate(() => window.__sfxLog)));

  await uiClick(a, 'sb-stop-gop');
  const gotStop = await poll(b, () =>
    (window.__sfxLog || []).some((e) => e[0] === 'gop' && e[1] === 'stop'),
  );
  check('stop syncs to B', Boolean(gotStop), JSON.stringify(await b.evaluate(() => window.__sfxLog)));

  // --- 3. Gunshot sync: A enters battle mode and fires ---
  await a.keyboard.press('KeyB');
  await a.waitForTimeout(400);
  await a.mouse.click(640, 360);
  const gotShot = await poll(b, () => (window.__shotLog || []).length > 0);
  check('gunshot syncs to B', Boolean(gotShot), JSON.stringify(await b.evaluate(() => window.__shotLog)));

  // --- 4. Remote interpolation: A teleports far, B's remote must track ---
  await a.evaluate(() => window.__game.player.teleport(0, 3, -200));
  // Wait until B's rendered remote is within 80m of the target — at ~1fps
  // the lerp needs many real seconds to converge, so poll with a long budget.
  let finalPos = null;
  let dist = Infinity;
  const startTrack = Date.now();
  while (Date.now() - startTrack < 60000) {
    const pos = await b.evaluate(() => window.__game.mp.getRemoteMapPositions());
    if (pos.length > 0) {
      finalPos = pos[0];
      dist = Math.hypot(finalPos.x - 0, finalPos.z - -200);
      if (dist < 80) break;
    }
    await b.waitForTimeout(1500);
  }
  if (finalPos) {
    check('remote tracks A teleport', dist < 80, `remote=(${finalPos.x.toFixed(1)},${finalPos.z.toFixed(1)}) dist=${dist.toFixed(1)}m`);
    const finite = Number.isFinite(finalPos.x) && Number.isFinite(finalPos.z);
    check('remote pose finite', finite);
  } else {
    check('remote appears for B', false, 'no remote after 60s');
  }
} finally {
  await browser.close();
}

check('no page errors on A', errors.a.length === 0, errors.a.slice(0, 3).join(' | '));
check('no page errors on B', errors.b.length === 0, errors.b.slice(0, 3).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log('AUDIO-SYNC: FAIL');
  process.exitCode = 1;
} else {
  console.log('AUDIO-SYNC: PASS');
}
