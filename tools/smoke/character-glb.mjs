/**
 * character.glb + sprint-latch smoke test:
 *  - GLB swaps in (visual differs from the old procedural body)
 *  - Shift once → sprint latches, speed reaches ~100 km/h
 *  - Shift again → sprint off
 *  - seated in a vehicle + battle aim pose render
 *
 * Usage: node tools/smoke/character-glb.mjs   (dev server on :5173)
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
    if (m.type() === 'warning' && m.text().includes('character.glb')) {
      errors.push(`GLB-WARN: ${m.text()}`);
    }
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.fill('#player-name', 'GlbCheck');
  await page.selectOption('#lobby-fx-select', 'performance');
  await page.click('#join-btn', { noWaitAfter: true });
  await page.waitForSelector('#hud:not([hidden])', { timeout: 240000 });
  await page.waitForTimeout(6000); // GLB fetch + swap

  // --- GLB present? ---
  const glb = await page.evaluate(() => {
    const p = window.__game.player;
    const model = p.glbModel;
    return {
      present: Boolean(model),
      visible: model ? model.visible : false,
      proceduralHidden: p.rootVisual ? p.rootVisual.visible === false : null,
      clips: p.glbActions ? [...p.glbActions.keys()] : [],
      anim: p.glbCurrent,
    };
  });
  check('GLB model attached', glb.present && glb.visible, JSON.stringify(glb));
  check('procedural body hidden', glb.proceduralHidden === true);
  check(
    'has Idle/Walk/Jog clips',
    ['Idle', 'Walk', 'Jog'].every((c) => glb.clips.includes(c)),
    glb.clips.join(','),
  );
  await page.screenshot({ path: 'tools/smoke/shots/glb-idle.png' });

  // --- Sprint latch: one Shift press, then walk ---
  await page.keyboard.press('ShiftLeft');
  await page.keyboard.down('KeyW');
  // Let speed ramp (lerp dt*14 → ~1s to top speed even at low fps)
  let sprintSpeed = 0;
  for (let i = 0; i < 20 && sprintSpeed < 24; i++) {
    await page.waitForTimeout(700);
    sprintSpeed = await page.evaluate(() => window.__game.player.speed);
  }
  const sprintInfo = await page.evaluate(() => ({
    speed: window.__game.player.speed,
    sprinting: window.__game.player.isSprinting,
    anim: window.__game.player.glbCurrent,
    pos: {
      x: Math.round(window.__game.player.group.position.x),
      z: Math.round(window.__game.player.group.position.z),
    },
  }));
  check(
    'sprint reaches ~100 km/h',
    sprintInfo.speed > 24,
    `${(sprintInfo.speed * 3.6).toFixed(0)} km/h (target 100)`,
  );
  check('isSprinting latched', sprintInfo.sprinting === true);
  check('GLB plays Jog while sprinting', sprintInfo.anim === 'Jog', sprintInfo.anim);
  await page.screenshot({ path: 'tools/smoke/shots/glb-sprint.png' });

  // --- Shift again → sprint off (latch cleared) but still moving ---
  await page.keyboard.press('ShiftLeft');
  // frameDt is capped at 0.05s, so at SwiftShader's ~1 fps speed decays
  // ~1 step per real second — poll instead of a fixed wait.
  let afterOff = { speed: 999, sprinting: true, anim: '' };
  for (let i = 0; i < 25 && !(afterOff.sprinting === false && afterOff.speed < 10); i++) {
    await page.waitForTimeout(800);
    afterOff = await page.evaluate(() => ({
      speed: window.__game.player.speed,
      sprinting: window.__game.player.isSprinting,
      anim: window.__game.player.glbCurrent,
    }));
  }
  check('second Shift press stops sprint', afterOff.sprinting === false && afterOff.speed < 10,
    `sprinting=${afterOff.sprinting} speed=${afterOff.speed.toFixed(1)} anim=${afterOff.anim}`);
  await page.keyboard.up('KeyW');

  // --- Battle aim pose ---
  await page.keyboard.press('KeyB');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'tools/smoke/shots/glb-battle.png' });

  // --- Seated in a vehicle ---
  await page.keyboard.press('KeyB'); // leave battle
  // Stand beside the supercar (spawn 22,94), not on its roof, and clear any
  // wasted/transition state left over from the battle phase.
  await page.evaluate(() => {
    window.__game.wastedTimer = 0;
    window.__game.player.transitionMode = 'none';
    window.__game.player.teleport(24.6, 0.15, 94);
  });
  await page.waitForTimeout(800);
  await page.keyboard.press('KeyE');
  // Enter transition is 1.15 *game* seconds; frameDt caps at 0.05, so at
  // ~1 fps it needs ~25+ real seconds — poll with a generous budget.
  let seat = { mode: 'foot', seated: false };
  for (let i = 0; i < 75 && seat.mode !== 'driving'; i++) {
    await page.waitForTimeout(800);
    seat = await page.evaluate(() => ({
      mode: window.__game.mode,
      seated: window.__game.player.isSeated,
      transition: window.__game.player.transitionMode,
    }));
  }
  check('enters vehicle', seat.mode === 'driving' && seat.seated === true, JSON.stringify(seat));
  await page.screenshot({ path: 'tools/smoke/shots/glb-seated.png' });
} finally {
  await browser.close();
}

check('no page errors', errors.length === 0, errors.slice(0, 4).join(' | '));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
console.log(failed.length ? 'CHARACTER-GLB: FAIL' : 'CHARACTER-GLB: PASS');
if (failed.length) process.exitCode = 1;
