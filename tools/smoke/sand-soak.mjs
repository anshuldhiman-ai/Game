/**
 * Aggressive desert soak: quality preset, weapons, grenades, explosions and
 * driving through the Thar Desert while collecting every page/console error.
 *
 * Usage: node tools/smoke/sand-soak.mjs   (dev server must be on :5173)
 */
import { chromium } from 'playwright-core';

const EXE =
  process.env.CHROME_PATH ||
  `${process.env.LOCALAPPDATA}/ms-playwright/chromium-1228/chrome-win64/chrome.exe`;
const URL = process.env.GAME_URL || 'http://localhost:5173';

const errors = [];
const warnings = [];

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

async function shot(page, name) {
  await page.screenshot({ path: `tools/smoke/shots/soak-${name}.png` });
  console.log(`[soak] ${name} — errors=${errors.length}`);
}

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (err) => errors.push(`PAGEERROR: ${err.message}\n${err.stack || ''}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`CONSOLE: ${msg.text()}`);
    else if (msg.type() === 'warning') warnings.push(msg.text());
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.fill('#player-name', 'SoakBot');
  await page.selectOption('#lobby-fx-select', 'quality'); // heaviest preset
  await page.click('#join-btn');
  await page.waitForSelector('#hud:not([hidden])', { timeout: 180000 });
  console.log('[soak] world loaded (quality preset)');
  await page.waitForTimeout(3000);

  // 1. Walk around the north desert on foot, firing the weapon repeatedly.
  await page.evaluate(() => window.__game.player.teleport(0, 3, -250));
  await page.waitForTimeout(1500);
  for (let i = 0; i < 6 && !errors.length; i++) {
    await page.mouse.click(640, 360); // fire toward crosshair
    await page.waitForTimeout(400);
  }
  await shot(page, 'north-fire');

  // 2. Throw grenades (X key) in the desert.
  for (let i = 0; i < 3 && !errors.length; i++) {
    await page.keyboard.press('KeyX');
    await page.waitForTimeout(700);
  }
  await page.waitForTimeout(2500); // fuse + explosions
  await shot(page, 'north-grenade');

  // 3. Enter a car and drive across dunes (spawn near city, drive toward desert).
  await page.evaluate(() => window.__game.player.teleport(0, 3, 48));
  await page.waitForTimeout(1000);
  await page.keyboard.press('KeyE'); // enter nearest vehicle
  await page.waitForTimeout(800);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(6000);
  await page.keyboard.up('KeyW');
  await shot(page, 'driving');

  // 4. Teleport-car into the middle of the dunes and floor it.
  await page.evaluate(() => {
    const g = window.__game;
    const av = g.activeVehicle;
    if (av) av.teleport(-30, 2, -285, 0.2);
  });
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(5000);
  await page.keyboard.up('KeyW');
  await shot(page, 'dunes-driving');

  // 5. Exit vehicle, soak the haveli + fort gate corners on foot.
  await page.keyboard.press('KeyE');
  await page.waitForTimeout(500);
  for (const [x, z] of [
    [-255, 262],
    [-90, -246],
    [266, 64],
    [-315, -310],
  ]) {
    if (errors.length) break;
    await page.evaluate(([tx, tz]) => window.__game.player.teleport(tx, 3, tz), [x, z]);
    await page.waitForTimeout(1500);
    for (let i = 0; i < 3; i++) {
      await page.mouse.click(640, 360);
      await page.waitForTimeout(300);
    }
  }
  await shot(page, 'corners');

  // 6. Check the Ram Mandir warning system: enter battle mode, aim at the
  //    Ram Mandir from just outside it and fire 10 shots.
  await page.evaluate(() => window.__game.player.teleport(-54, 3, -40));
  await page.waitForTimeout(800);
  await page.keyboard.press('KeyB'); // toggle battle mode (gun out)
  await page.waitForTimeout(400);
  for (let i = 0; i < 10; i++) {
    await page.evaluate(() => {
      const g = window.__game;
      g.input.cameraYaw = 0; // camera sits +Z of player, looking -Z at the mandir
      g.input.cameraPitch = 0.35;
    });
    await page.mouse.click(640, 360);
    await page.waitForTimeout(280);
  }
  await shot(page, 'ram-warnings');

  const warningVisible = await page.evaluate(
    () => !document.getElementById('ram-warning').hidden ||
      !document.getElementById('ban-overlay').hidden,
  );
  console.log(`[soak] warning/ban UI visible after 10 shots: ${warningVisible}`);
} finally {
  await browser.close();
}

if (warnings.length) {
  console.log(`\n[soak] ${warnings.length} console warning(s):`);
  for (const w of warnings.slice(0, 10)) console.log(`  WARN ${w}`);
}
if (errors.length) {
  console.log(`\n[soak] FAILED — ${errors.length} error(s):`);
  for (const e of errors) console.log(`  ${e}\n`);
  process.exitCode = 1;
} else {
  console.log('\n[soak] OK — no page/console errors');
}
