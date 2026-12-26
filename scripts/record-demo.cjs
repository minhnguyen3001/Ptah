// Records the README demo: a slow, scripted walkthrough of the live site on the real GPU (Metal, macOS).
// Usage: node scripts/record-demo.cjs <output dir>   then convert the .webm, e.g.
//   ffmpeg -ss 0.6 -i in.webm -vf "fps=7,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=48:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" -loop 0 docs/images/demo.gif
const { chromium } = require('@playwright/test');
const out = process.argv[2];
(async () => {
  const b = await chromium.launch({ headless: false, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir: out, size: { width: 1280, height: 720 } } });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const d = document.createElement('div');
      d.style.cssText = 'position:fixed;left:-50px;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(255,255,255,.55);border:3px solid #14b8a6;box-shadow:0 0 6px rgba(0,0,0,.5);pointer-events:none;z-index:2147483647;transition:transform .08s,background .08s';
      document.body.appendChild(d);
      addEventListener('mousemove', (e) => { d.style.left = e.clientX + 'px'; d.style.top = e.clientY + 'px'; }, true);
      addEventListener('mousedown', () => { d.style.transform = 'scale(.65)'; d.style.background = 'rgba(20,184,166,.9)'; }, true);
      addEventListener('mouseup', () => { d.style.transform = 'scale(1)'; d.style.background = 'rgba(255,255,255,.55)'; }, true);
    });
  });
  const ease = (t) => t * t * (3 - 2 * t);
  let cx = 640, cy = 360;
  async function glide(x, y, ms = 900) {
    const n = Math.max(8, Math.round(ms / 25)), x0 = cx, y0 = cy;
    for (let i = 1; i <= n; i++) { const e = ease(i / n); await page.mouse.move(x0 + (x - x0) * e, y0 + (y - y0) * e); await page.waitForTimeout(ms / n); }
    cx = x; cy = y;
  }
  async function clickEl(loc, ms = 900) {
    const bb = await loc.boundingBox(); await glide(bb.x + bb.width / 2, bb.y + bb.height / 2, ms);
    await page.waitForTimeout(250); await page.mouse.down(); await page.waitForTimeout(120); await page.mouse.up();
  }
  const marks = {};
  await page.goto('https://minhnguyen3001.github.io/Ptah/');
  await page.waitForTimeout(1000);
  marks.landing = (Date.now() - t0) / 1000;
  await clickEl(page.getByRole('button', { name: /Chicago Loop/ }));
  await page.getByRole('button', { name: 'Start exploring' }).waitFor({ timeout: 120000 });
  marks.loaded = (Date.now() - t0) / 1000;
  await page.waitForTimeout(800);
  await clickEl(page.getByRole('button', { name: 'Start exploring' }));
  await page.waitForTimeout(2500);
  marks.city = (Date.now() - t0) / 1000;
  await clickEl(page.getByRole('button', { name: 'Aerial' })); await page.waitForTimeout(3000);
  await glide(620, 420, 700); await page.mouse.down(); await glide(720, 408, 3500); await page.mouse.up();
  await page.waitForTimeout(1000);
  await clickEl(page.getByRole('button', { name: 'District' })); await page.waitForTimeout(3000);
  const box = await page.locator('.viewport canvas').boundingBox();
  for (const [dx, dy] of [[0, 0], [40, 30], [-60, 20], [80, -40], [-30, -60], [120, 60]]) {
    await glide(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, 900); await page.waitForTimeout(200);
    await page.mouse.down(); await page.waitForTimeout(100); await page.mouse.up(); await page.waitForTimeout(700);
    if (await page.locator('.inspector').isVisible()) break;
  }
  await page.waitForTimeout(2500);
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  await clickEl(page.getByRole('button', { name: 'Traffic', exact: true })); await page.waitForTimeout(2500);
  await clickEl(page.getByRole('button', { name: 'Aerial' })); await page.waitForTimeout(3000);
  const sel = page.getByLabel('Jump to time');
  const sb = await sel.boundingBox(); await glide(sb.x + sb.width / 2, sb.y + sb.height / 2, 900); await page.waitForTimeout(300);
  await sel.selectOption({ label: '17:30 evening rush' }); await page.waitForTimeout(3500);
  marks.end = (Date.now() - t0) / 1000;
  console.log(JSON.stringify(marks));
  await ctx.close(); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
