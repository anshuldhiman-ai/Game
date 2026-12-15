/**
 * Two-client multiplayer sync test over the real Supabase room:
 *  - client A joins, moves/teleports around
 *  - client B joins and watches A as a remote
 *  - asserts: remote appears, tracks movement, scene light count does NOT
 *    scale with player count, zero page errors on both sides.
 *
 * Usage: node tools/smoke/net-sync.mjs   (dev server must be on :5173)
 */
import { chromium } from 'playwright-core';

const EXE =
  process.env.CHROME_PATH ||
  `${process.env.LOCALAPPDATA}/ms-playwright/chromium-1228/chrome-win64/chrome.exe`;
const URL = process.env.GAME_URL || 'http://localhost:5173';
const ROOM = `smoke-${Date.now().toString(36)}`;

const errors = { a: [], b: [] };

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
  await page.click('#join-btn');
  await page.waitForSelector('#hud:not([hidden])', { timeout: 300000 });
  await page.waitForTimeout(2500);
}

/**
 * Software rendering makes one full-speed client starve the second client's
 * world build, so throttle A's frame loop to ~5fps while B joins, then restore.
 */
async function setFrameThrottle(page, fps) {
  await page.evaluate((targetFps) => {
    const w = window;
    if (targetFps <= 0) {
      if (w.__origRaf) {
        window.requestAnimationFrame = w.__origRaf;
        w.__origRaf = null;
      }
      return;
    }
    if (!w.__origRaf) {
      w.__origRaf = window.requestAnimationFrame.bind(window);
      w.__rafLast = 0;
      const orig = w.__origRaf;
      const minGap = 1000 / targetFps;
      window.requestAnimationFrame = (cb) =>
        orig((t) => {
          if (t - w.__rafLast >= minGap) {
            w.__rafLast = t;
            cb(t);
          } else {
            window.requestAnimationFrame(cb); // retry the same callback later
          }
        });
    }
  }, fps);
}

const browser = await chromium.launch({
  executablePath: EXE,
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});

try {
  const ctxA = await browser.newContext({ viewport: { width: 960, height: 540 } });
  const ctxB = await browser.newContext({ viewport: { width: 960, height: 540 } });
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  watch(pageA, 'a');
  watch(pageB, 'b');

  console.log(`[net] room=${ROOM} — joining A...`);
  await join(pageA, 'Alpha');
  console.log('[net] A in. throttling A and joining B...');
  await setFrameThrottle(pageA, 5);
  await join(pageB, 'Bravo');
  await setFrameThrottle(pageA, 0); // restore full speed
  console.log('[net] both clients in');

  // Baseline: how many real lights exist with 2 players (should be constant —
  // remote headlights must not add SpotLights).
  const lightCount = await pageB.evaluate(() => {
    let spot = 0;
    let point = 0;
    window.__game.scene.traverse((o) => {
      if (!o.visible) return;
      if (o.isSpotLight) spot++;
      if (o.isPointLight) point++;
    });
    return { spot, point };
  });
  console.log(`[net] visible lights with 2 clients: ${JSON.stringify(lightCount)}`);

  // A teleports through waypoints; B should see the remote track them.
  const waypoints = [
    [0, 48],
    [100, 48],
    [-150, -100],
    [0, -250],
  ];
  let tracked = null;
  for (const [x, z] of waypoints) {
    await pageA.evaluate(([tx, tz]) => window.__game.player.teleport(tx, 3, tz), [x, z]);
    await pageA.waitForTimeout(2500);
    const pos = await pageB.evaluate(() => window.__game.mp.getRemoteMapPositions());
    console.log(`[net] A at (${x},${z}) → B sees ${pos.length} remote(s): ${JSON.stringify(pos)}`);
    if (pos.length > 0) tracked = pos[0];
  }

  // Let B's interpolation settle on the last waypoint, then verify tracking.
  await pageB.waitForTimeout(3000);
  const finalPos = await pageB.evaluate(() => window.__game.mp.getRemoteMapPositions());
  const target = waypoints[waypoints.length - 1];
  const near =
    finalPos.length > 0 &&
    Math.hypot(finalPos[0].x - target[0], finalPos[0].z - target[1]) < 40;

  // Remote pose should be finite & moving (interpolation alive, not NaN/frozen).
  const pose1 = await pageB.evaluate(() => window.__game.mp.getRemoteMapPositions());
  await pageA.evaluate(() => window.__game.player.teleport(50, 3, 100));
  await pageB.waitForTimeout(4000);
  const pose2 = await pageB.evaluate(() => window.__game.mp.getRemoteMapPositions());
  const moved =
    pose1.length > 0 &&
    pose2.length > 0 &&
    Math.hypot(pose2[0].x - pose1[0].x, pose2[0].z - pose1[0].z) > 20;

  const allFinite = [...(finalPos || []), ...(pose2 || [])].every(
    (p) => Number.isFinite(p.x) && Number.isFinite(p.z),
  );

  console.log(`[net] tracked=${Boolean(tracked)} nearFinal=${near} moved=${moved} finite=${allFinite}`);
  const pass = Boolean(tracked) && near && moved && allFinite &&
    lightCount.spot <= 3 && // local headlights only
    errors.a.length === 0 && errors.b.length === 0;
  console.log(pass ? 'NET-SYNC: PASS' : 'NET-SYNC: FAIL');
  if (!pass) process.exitCode = 1;
} finally {
  await browser.close();
}

for (const tag of ['a', 'b']) {
  if (errors[tag].length) {
    console.log(`\n[net] client ${tag} errors:`);
    for (const e of errors[tag]) console.log(`  ${e}`);
  }
}
