/**
 * Two-client remote GLB test: does a friend's character render correctly?
 *  1. Remote appears for B with the GLB attached (bones registered)
 *  2. A enters battle → B's remote shows battleMode + aim pose + rifle
 *  3. A enters a car → B's remote folds into the seat
 *  4. Screenshots of B's view for visual sign-off
 *  5. Zero page errors on both clients
 *
 * Client B joins first and is parked (rAF frozen) while A builds, so the two
 * software-rendered worlds never fight for CPU during a world build.
 *
 * Usage: node tools/smoke/remote-glb.mjs   (dev server must be on :5173)
 */
import { chromium } from 'playwright-core';

const EXE =
  process.env.CHROME_PATH ||
  `${process.env.LOCALAPPDATA}/ms-playwright/chromium-1228/chrome-win64/chrome.exe`;
const URL = process.env.GAME_URL || 'http://localhost:5173';
const ROOM = `rglb-${Date.now().toString(36)}`;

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

async function poll(page, fn, timeoutMs = 60000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await page.evaluate(fn);
    if (last) return last;
    await page.waitForTimeout(700);
  }
  return last;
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
  const b = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  watch(b, 'b');
  console.log('[rglb] joining B (watcher)...');
  await join(b, 'Bravo');
  await setPaused(b, true);

  const a = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  watch(a, 'a');
  console.log('[rglb] B parked. joining A...');
  await join(a, 'Alpha');
  console.log('[rglb] A in. resuming B.');
  await setPaused(b, false);
  await b.waitForTimeout(2000);

  // --- 1. Remote appears with the GLB attached ---
  // Stand A a few metres in front of B's spawn so the camera sees them.
  await a.evaluate(() => window.__game.player.teleport(3.2, 0.15, 16));
  let remoteInfo = null;
  let riState = null;
  const riStart = Date.now();
  while (Date.now() - riStart < 60000) {
    riState = await b.evaluate(() => {
      const c = [...(window.__game.mp.remotes?.values() || [])][0]?.character ?? null;
      if (!c) return null;
      return {
        hasModel: Boolean(c.glbModel),
        visible: c.glbModel ? c.glbModel.visible : false,
        boneCount: c.glbBones ? c.glbBones.size : 0,
        anim: c.glbCurrent,
      };
    });
    if (riState && riState.hasModel && riState.visible && riState.boneCount >= 50) {
      remoteInfo = riState;
      break;
    }
    await b.waitForTimeout(700);
  }
  check(
    'remote has GLB with bones',
    Boolean(remoteInfo),
    JSON.stringify(remoteInfo ?? riState),
  );

  // --- 2. Battle sync: A toggles battle → remote aims with rifle ---
  // poll() returns on the first truthy value, so the check fn itself must
  // return null until the condition holds (A's first frame can take seconds
  // under SwiftShader, so this needs a real wait, not a single read).
  await a.keyboard.press('KeyB');
  let aim = null;
  let aimState = null;
  const aimStart = Date.now();
  while (Date.now() - aimStart < 60000) {
    aimState = await b.evaluate(() => {
      const c = [...(window.__game.mp.remotes?.values() || [])][0]?.character ?? null;
      if (!c) return null;
      const rArm = c.glbBones?.get('RightArm');
      return {
        battle: c.battleMode === true,
        rArmX: rArm ? +rArm.rotation.x.toFixed(2) : null,
        weapon: c.battleWeapon ? c.battleWeapon.visible : null,
      };
    });
    if (aimState && aimState.battle && aimState.rArmX !== null && aimState.rArmX < -1 && aimState.weapon === true) {
      aim = aimState;
      break;
    }
    await b.waitForTimeout(700);
  }
  check(
    'remote enters battle aim pose',
    Boolean(aim),
    JSON.stringify(aim ?? aimState),
  );
  await b.screenshot({ path: 'tools/smoke/shots/remote-glb-battle.png', timeout: 120000 });

  // --- 3. Seated: A enters the supercar → remote folds into the seat ---
  await a.evaluate(() => {
    window.__game.wastedTimer = 0;
    window.__game.player.transitionMode = 'none';
    window.__game.player.teleport(24.6, 0.15, 94);
  });
  await a.waitForTimeout(600);
  await a.keyboard.press('KeyE');
  // The enter transition is 1.15 *game* seconds = 23+ frames; with both
  // SwiftShader worlds rendering, that can exceed 90 real seconds.
  const aDriving = await poll(
    a,
    () => window.__game.mode === 'driving',
    240000,
  );
  check('A enters vehicle', Boolean(aDriving), `mode=${await a.evaluate(() => window.__game.mode)}`);

  // Move B so the car is in frame (camera looks down -z).
  await b.evaluate(() => window.__game.player.teleport(24.6, 0.15, 103));
  let seat = null;
  let seatState = null;
  const seatStart = Date.now();
  while (Date.now() - seatStart < 90000) {
    seatState = await b.evaluate(() => {
      const c = [...(window.__game.mp.remotes?.values() || [])][0]?.character ?? null;
      if (!c) return null;
      const lu = c.glbBones?.get('LeftUpLeg');
      return {
        seated: c.isSeated === true,
        legX: lu ? +lu.rotation.x.toFixed(2) : null,
      };
    });
    if (seatState && seatState.seated && seatState.legX !== null && seatState.legX < -1) {
      seat = seatState;
      break;
    }
    await b.waitForTimeout(700);
  }
  check(
    'remote folds into seat',
    Boolean(seat),
    JSON.stringify(seat ?? seatState),
  );
  await b.screenshot({ path: 'tools/smoke/shots/remote-glb-seated.png', timeout: 120000 });
} finally {
  await browser.close();
}

check('no page errors on A', errors.a.length === 0, errors.a.slice(0, 3).join(' | '));
check('no page errors on B', errors.b.length === 0, errors.b.slice(0, 3).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log('REMOTE-GLB: FAIL');
  process.exitCode = 1;
} else {
  console.log('REMOTE-GLB: PASS');
}
