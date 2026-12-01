import { expect, test } from '@playwright/test';

// End-to-end: real OSM data (network required), real WebGL (SwiftShader in headless CI).
test('load a real city, inspect, edit, undo, simulate', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Any real city/ })).toBeVisible();
  await page.screenshot({ path: 'test-results/01-landing.png' });

  await page.getByRole('button', { name: /Chicago Loop/ }).click();
  await expect(page.getByText(/Building Chicago Loop/)).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Quick tour' })).toBeVisible({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Start exploring' }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: 'test-results/02-city.png' });

  // Live simulation is running with several agent types.
  const agents = page.locator('.kinds');
  await expect(agents).toContainText('Cars');
  const total = async () => (await agents.locator('b').allInnerTexts()).reduce((s, x) => s + Number(x), 0);
  // streamed tiles may restart the simulation once, so give it time to repopulate
  await expect.poll(total, { timeout: 20_000 }).toBeGreaterThan(20);

  // Click near the center to select something and confirm the inspector opens.
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  let opened = false;
  for (const [dx, dy] of [[0, 0], [40, 30], [-60, 20], [80, -40], [-30, -60], [120, 60]]) {
    await page.mouse.click(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy);
    if (await page.locator('.inspector').isVisible()) { opened = true; break; }
  }
  expect(opened).toBe(true);
  await page.screenshot({ path: 'test-results/03-inspect.png' });

  // Place a building with the build tool, then undo it.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Place building' }).click();
  // Dense downtowns have few empty spots, so try a few until one is open ground.
  const proposedOne = page.getByRole('button', { name: /Proposed · 1/ });
  for (const [fx, fy] of [[0.88, 0.2], [0.9, 0.5], [0.15, 0.2], [0.85, 0.75], [0.5, 0.15]]) {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await page.waitForTimeout(300);
    if (await proposedOne.isVisible()) break;
  }
  await expect(proposedOne).toBeVisible();
  await page.getByRole('button', { name: 'Show dashboard' }).click();
  await expect(page.locator('.dashboard .metric').filter({ hasText: 'Buildings' })).toContainText('+1');
  await page.screenshot({ path: 'test-results/04-built.png' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: /^Proposed$/ })).toBeVisible();

  // Camera modes and time of day.
  await page.getByRole('button', { name: 'Street' }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/05-street.png' });
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.waitForTimeout(1200);
  await page.locator('.time').fill('79200');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/06-night.png' });

  // Busy public map servers produce resource errors that the mirror failover handles; script errors still fail.
  expect(errors.filter((e) => !/favicon|Failed to load resource/.test(e))).toEqual([]);
});

test('hilly city loads real terrain', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Nob Hill/ }).click();
  await expect(page.locator('.attribution')).toContainText('AWS Terrain Tiles', { timeout: 90_000 });
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: 'test-results/07-terrain.png' });
  await page.getByRole('button', { name: 'Street' }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/08-terrain-street.png' });
});

test('coastal city renders sea from coastlines', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /^Central/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 90_000 });
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: 'test-results/09-coast.png' });
});

test('2D plan view: pack data, select, build, undo, simulate', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Shibuya/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 }); // from the static pack
  await page.getByRole('button', { name: '2D plan' }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/10-plan2d.png' });
  await expect(page.locator('.kinds')).toContainText('Cars');

  const box = (await page.locator('.viewport canvas').boundingBox())!;
  let opened = false;
  for (const [fx, fy] of [[0.5, 0.5], [0.55, 0.45], [0.45, 0.55], [0.6, 0.6], [0.4, 0.4]]) {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    if (await page.locator('.inspector').isVisible()) { opened = true; break; }
  }
  expect(opened).toBe(true);

  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.getByRole('button', { name: 'Place building' }).click();
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.08 + 70); // outside the loaded circle = open ground
  await expect(page.getByRole('button', { name: /Proposed · 1/ })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: /^Proposed$/ })).toBeVisible();
  await page.getByRole('button', { name: '3D view' }).click();
  await page.waitForTimeout(1000);
  expect(errors).toEqual([]);
});

test('traffic layer and signals (Manhattan pack)', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Midtown Manhattan/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 });
  await expect(page.locator('.clock')).not.toHaveText('00:00', { timeout: 30_000 });
  // jump to the evening rush and switch the flow colours on from the sim bar
  await page.getByLabel('Jump to time').selectOption({ label: '17:30 evening rush' });
  await expect(page.locator('.clock')).toHaveText(/^17:3/);
  await page.getByRole('button', { name: 'Traffic', exact: true }).click();
  await expect(page.getByLabel('Traffic flow')).toBeChecked();
  await expect(page.locator('.hourly')).toBeVisible({ timeout: 10_000 });
  // the same hour on the real city fills the second series: a before/after comparison
  await page.getByRole('button', { name: 'Original', exact: true }).click();
  await expect(page.locator('.hourly')).toContainText('Real city', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Proposed', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save image' }).click();
  expect((await download).suggestedFilename()).toMatch(/^ptah-.*\.png$/);
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: '20×' }).click();
  await page.waitForTimeout(6000);
  await page.screenshot({ path: 'test-results/11-traffic-3d.png' });
  await page.getByRole('button', { name: '2D plan' }).click();
  await page.getByRole('button', { name: 'District' }).click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'test-results/12-traffic-2d.png' });
  await page.getByRole('button', { name: '3D view' }).click();
});

test('draw a metro line and see riders', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Shibuya/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 });
  await page.getByRole('button', { name: '2D plan' }).click();
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.getByRole('button', { name: 'Transit line' }).click();
  await page.getByRole('button', { name: 'Elevated metro' }).click();
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  for (const [fx, fy] of [[0.3, 0.35], [0.45, 0.5], [0.55, 0.55], [0.7, 0.68]]) await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await page.getByRole('button', { name: 'Finish line' }).click();
  // the line appears once the simulation restarts with it (2 s debounce, then the world is handed over)
  await expect(page.locator('.lines')).toContainText('Metro A', { timeout: 20_000 });
  // run it more often: more trains on the line
  const metroRow = page.locator('.lines li').filter({ hasText: 'Metro A' });
  const count = async () => Number((await metroRow.locator('small').first().innerText()).match(/(\d+) vehicle/)?.[1] ?? 0);
  const before = await count();
  await page.getByLabel('How often Metro A runs').selectOption({ label: 'every 2 min' });
  await expect.poll(count, { timeout: 20_000 }).toBeGreaterThan(before);
  await page.getByRole('button', { name: '20×' }).click();
  await page.waitForTimeout(8000);
  await page.screenshot({ path: 'test-results/13-metro-2d.png' });
  await page.getByRole('button', { name: '3D view' }).click();
  await page.getByRole('button', { name: 'District' }).click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'test-results/14-metro-3d.png' });
  const text = await page.locator('.lines').innerText();
  expect(text).toMatch(/Metro A/);
});

test('scenarios, comparison and share link round-trip', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => { localStorage.setItem('gcs.onboarded.v1', '1'); localStorage.setItem('gcs.view', '2d'); });
  await page.goto('/');
  await page.getByRole('button', { name: /Shibuya/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Aerial' }).click();
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  // Proposal A: one building outside the loaded circle.
  await page.getByRole('button', { name: 'Place building' }).click();
  await page.mouse.click(box.x + box.width * 0.08, box.y + box.height * 0.4);
  await expect(page.getByRole('button', { name: /Proposed · 1/ })).toBeVisible();
  // Proposal B: duplicate, then add another.
  await page.getByLabel('Scenario').selectOption('__dup');
  await page.mouse.click(box.x + box.width * 0.1, box.y + box.height * 0.5);
  await expect(page.getByRole('button', { name: /Proposed · 2/ })).toBeVisible();
  await expect(page.locator('.compare')).toContainText('Proposal B');
  await page.getByLabel('Scenario').selectOption({ label: 'Proposal A' });
  await expect(page.getByRole('button', { name: /Proposed · 1/ })).toBeVisible();
  // Share and reopen in a fresh page.
  await page.getByRole('button', { name: 'Share' }).click();
  await expect(page.locator('.hint')).toContainText('Share link copied');
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toContain('#plan=');
  const other = await context.newPage();
  await other.goto(url);
  await expect(other.getByRole('button', { name: /Proposed · 1/ })).toBeVisible({ timeout: 30_000 });
  await expect(other.locator('.project input')).toHaveValue(/Shibuya — Proposal A/);
});

test('zone an area and see buildings and capacity appear', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('gcs.onboarded.v1', '1'); localStorage.setItem('gcs.view', '2d'); });
  await page.goto('/');
  await page.getByRole('button', { name: /Nob Hill/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.getByRole('button', { name: 'Zone area' }).click();
  await page.getByLabel('Zone use').selectOption('residential');
  await page.getByRole('button', { name: 'High' }).click();
  // the city now extends past the start circle, so redevelop existing blocks (replace) near the centre
  await page.getByLabel('Replace existing').check();
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  for (const [fx, fy] of [[0.42, 0.42], [0.58, 0.42], [0.58, 0.58], [0.42, 0.58]]) await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await page.getByRole('button', { name: 'Finish zone' }).click();
  await expect(page.locator('.dashboard .metric').filter({ hasText: 'Housing capacity' })).toContainText('+');
  await page.screenshot({ path: 'test-results/15-zone-2d.png' });
  await page.getByRole('button', { name: '3D view' }).click();
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'test-results/16-zone-3d.png' });
});

test('interactive tour advances on real actions', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.view', '2d'));
  await page.goto('/');
  await page.getByRole('button', { name: /Shibuya/ }).click();
  await page.getByRole('button', { name: 'Take the 1-minute tour' }).click({ timeout: 30_000 });
  await expect(page.locator('.tour')).toContainText('Step 1 of 6');
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  await page.mouse.move(box.x + 700, box.y + 450);
  await page.mouse.down();
  await page.mouse.move(box.x + 600, box.y + 380, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.tour')).toContainText('Step 2 of 6', { timeout: 5000 });
  for (const [fx, fy] of [[0.5, 0.5], [0.45, 0.55], [0.55, 0.45], [0.6, 0.6]]) {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    if (await page.locator('.inspector').isVisible()) break;
  }
  await expect(page.locator('.tour')).toContainText('Step 3 of 6');
  await page.getByRole('button', { name: 'Skip tour' }).click();
  await expect(page.locator('.tour')).toHaveCount(0);
});

test('underground x-ray shows subway tunnels', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Midtown Manhattan/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 });
  await page.getByLabel('Underground (x-ray)').check();
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'test-results/17-underground.png' });
});

test('advisor points at problems and flies there', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Nob Hill/ }).click();
  await expect(page.locator('.advisor')).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: 'test-results/18-advisor.png' });
  const show = page.getByRole('button', { name: 'Show me →' }).first();
  if (await show.isVisible()) await show.click();
  await page.getByLabel('Take a challenge').selectOption('transit');
  await expect(page.locator('.challenge')).toContainText('Transit for all');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/19-challenge.png' });
});

test('real subway lines with stations carry riders', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Midtown Manhattan/ }).click();
  await expect(page.locator('.lines')).toContainText('Subway', { timeout: 90_000 });
  await page.getByRole('button', { name: '60×' }).click();
  await page.waitForTimeout(10000);
  await page.locator('.lines').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/20-subway-lines.png' });
});

test('pin a note and see it travel in a share link', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => { localStorage.setItem('gcs.onboarded.v1', '1'); localStorage.setItem('gcs.view', '2d'); });
  page.on('dialog', (d) => d.accept('Protected bike lane here'));
  await page.goto('/');
  await page.getByRole('button', { name: /Shibuya/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Note pin' }).click();
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.55);
  await expect(page.locator('.notes')).toContainText('Protected bike lane here');
  await page.screenshot({ path: 'test-results/21-note.png' });
  await page.getByRole('button', { name: 'Share' }).click();
  await expect(page.locator('.hint')).toContainText('Share link copied');
  const url = await page.evaluate(() => navigator.clipboard.readText());
  const other = await context.newPage();
  await other.goto(url);
  await expect(other.locator('.notes')).toContainText('Protected bike lane here', { timeout: 30_000 });
});

test('weather changes the scene', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Shibuya/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByLabel('Weather').selectOption('rain');
  await page.getByRole('button', { name: 'Street' }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: 'test-results/22-rain.png' });
  await page.getByLabel('Weather').selectOption('snow');
  await page.getByRole('button', { name: 'District' }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: 'test-results/23-snow.png' });
});

test('Amsterdam shows bike network and cyclists', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('gcs.onboarded.v1', '1'); localStorage.setItem('gcs.view', '2d'); });
  await page.goto('/');
  await page.getByRole('button', { name: /Amsterdam/ }).click();
  await expect(page.locator('.dashboard .metric').filter({ hasText: 'Bike network' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'District' }).click();
  await page.waitForTimeout(4000);
  await page.screenshot({ path: 'test-results/24-amsterdam-2d.png' });
});

test('the city streams in tile by tile beyond the starting area', async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => { localStorage.setItem('gcs.onboarded.v1', '1'); localStorage.setItem('gcs.quality', 'medium'); });
  await page.goto('/');
  await page.getByRole('button', { name: /Chicago Loop/ }).click();
  await expect(page.locator('.attribution')).toContainText('map 1/30', { timeout: 60_000 });
  const count = async () => Number((/([\d,]+) buildings/.exec(await page.locator('.attribution').innerText())?.[1] ?? '0').replace(/,/g, ''));
  const first = await count();
  await expect.poll(count, { timeout: 240_000, intervals: [5000] }).toBeGreaterThan(first * 1.5);
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'test-results/25-tiles.png' });
  console.log('TILES', first, '→', await count(), (await page.locator('.attribution').innerText()).slice(0, 90));
});

test('city ring shows ~10 km of the city', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Chicago Loop/ }).click();
  await expect(page.locator('.attribution')).toContainText('OpenFreeMap', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: 'City', exact: true }).click();
  // the scene must settle (regression: re-queued ring quarters kept rebuilding forever)
  await expect(page.locator('.attribution')).not.toContainText('building scene', { timeout: 120_000 });
  const tris = Number(/([\d.]+)M triangles/.exec((await page.locator('.attribution .perf').getAttribute('title')) ?? '')?.[1] ?? 0);
  expect(tris).toBeGreaterThan(0.3); // the whole ring is drawn, not just the detail centre
  await page.screenshot({ path: 'test-results/26-city-ring.png' });
  await page.getByRole('button', { name: '2D plan' }).click();
  await page.getByRole('button', { name: 'City', exact: true }).click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'test-results/27-city-ring-2d.png' });
});

test('city-ring buildings can be inspected and their detail loaded on request', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => { localStorage.setItem('gcs.onboarded.v1', '1'); localStorage.setItem('gcs.quality', 'medium'); });
  await page.goto('/');
  await page.getByRole('button', { name: /Chicago Loop/ }).click();
  await expect(page.locator('.attribution')).toContainText('OpenFreeMap', { timeout: 60_000 });
  await expect(page.locator('.attribution')).not.toContainText('building scene', { timeout: 90_000 });
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: 'City', exact: true }).click();
  await page.waitForTimeout(3000);
  await expect(page.locator('.attribution')).not.toContainText('building scene', { timeout: 120_000 });
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  let found = false;
  // probe the outer city, west of the lake, from the screen edge inwards: how far the detailed zone reaches
  // depends on how many pre-built tiles a city has, so fixed points broke as tiles were added
  // (on a loaded software renderer the fly-out to the City view can take many seconds, so keep probing a while)
  outer: for (let round = 0; round < 4; round++) {
    if (round) {
      // a click grabs the camera and stops a fly-out still in progress, so fly out again and let it finish
      await page.getByRole('button', { name: 'City', exact: true }).click();
      await page.waitForTimeout(6000);
    }
    for (const fx of [0.12, 0.17, 0.22, 0.27, 0.32])
      for (const fy of [0.35, 0.45, 0.55, 0.65, 0.75]) {
        await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
        if (await page.locator('.inspector').getByText('overview data').first().isVisible().catch(() => false)) { found = true; break outer; }
      }
    await page.keyboard.press('Escape');
  }
  await page.screenshot({ path: 'test-results/28-ring-inspect.png' });
  expect(found).toBe(true);
  await page.getByRole('button', { name: 'Load detail here' }).click();
  await expect(page.locator('.hint')).toContainText(/Loading the detailed map here|budget/);
});

test('city-ring buildings can be inspected in the 2D plan', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('gcs.onboarded.v1', '1'); localStorage.setItem('gcs.view', '2d'); });
  await page.goto('/');
  await page.getByRole('button', { name: /Chicago Loop/ }).click();
  await expect(page.locator('.attribution')).toContainText('OpenFreeMap', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: 'City', exact: true }).click();
  await page.waitForTimeout(4000);
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  let found = false;
  for (let fx = 0.12; fx < 0.45 && !found; fx += 0.03)
    for (const fy of [0.45, 0.55, 0.65]) {
      await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
      if (await page.locator('.inspector').getByText('overview data').first().isVisible().catch(() => false)) { found = true; break; }
    }
  expect(found).toBe(true);
});

test('an event crowd snaps to a nearby mapped venue', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('gcs.onboarded.v1', '1'); localStorage.setItem('gcs.view', '2d'); });
  await page.goto('/');
  await page.getByRole('button', { name: /Midtown Manhattan/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: 'Event crowd' }).click();
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  // Midtown is full of theatres: some click should land within 150 m of one
  let snapped = false;
  for (const [fx, fy] of [[0.5, 0.5], [0.45, 0.45], [0.55, 0.4], [0.4, 0.55], [0.6, 0.6], [0.5, 0.35]]) {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    const hint = await page.locator('.hint').innerText();
    expect(hint).toMatch(/will start arriving now/);
    if (/Show at|Game at|Concert at/.test(hint)) { snapped = true; break; }
  }
  expect(snapped).toBe(true);
});

test('walk area from a building shows 5- and 10-minute streets', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gcs.onboarded.v1', '1'));
  await page.goto('/');
  await page.getByRole('button', { name: /Amsterdam/ }).click();
  await expect(page.locator('.attribution')).toContainText('buildings', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Hide dashboard' }).click();
  await page.getByRole('button', { name: 'Aerial' }).click();
  await page.waitForTimeout(2500);
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  let opened = false;
  for (const [fx, fy] of [[0.5, 0.5], [0.52, 0.47], [0.47, 0.53], [0.55, 0.55], [0.45, 0.45], [0.58, 0.5]]) {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    if (await page.getByRole('button', { name: 'Walk area' }).isVisible().catch(() => false)) { opened = true; break; }
  }
  expect(opened).toBe(true);
  await page.getByRole('button', { name: 'Walk area' }).click();
  await expect(page.locator('.walk-key')).toContainText('10-minute walk');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/30-walk-area.png' });
});
