'use strict';
// End-to-end test -- boots the widget in the harness (headless Chromium) and
// exercises the real DOM. The complement to the jest unit tests.
//
//   make test-e2e-widget WIDGET=ztpRunReport   # from the dev-kit root
//
// The widget reads through POST /api/query/<module> with a field projection
// (an unprojected GET of the step collection is 14 MB on a real fleet and
// freezes the tab). Those routes have no harness handler, so this spec
// page.route-fulfills them from widgetAssets/fixtures/api3/ (NS1 philosophy:
// stub only what is unique to the scenario). Without the stubs each request
// 599s a HERMETIC-MISS and the run fails in globalTeardown.
//
// The fixture fleet is deliberately mixed: one clean device, one with a failed
// step in the CURRENT run, one mid-run, one queued, plus a PREVIOUS run whose
// failure must stay out of the default (latest-run) scope.

const path = require('path');
const fs = require('fs');
const { test, expect } = require('@playwright/test');
const { waitForRender } = require('../../../../fortisoar-widget-harness/tests/e2e/_render');

const HARNESS = 'http://localhost:14401';
const FIX = (n) => JSON.parse(fs.readFileSync(path.resolve(
  __dirname, '../../widget/widgetAssets/fixtures/api3/' + n + '.json'), 'utf8'));
const DEVICES = FIX('ztpf_devices');
const STEPS = FIX('ztpf_device_automation_steps');
const GROUPS = FIX('ztpf_run_groups');

// The widget no longer pulls the step collection -- it asks the platform to
// aggregate it (groupby device x run group x status, + sum/max/count) and then
// fetches records ONLY for the steps that failed. So the spec has to answer the
// way the server does. Deriving both from the same STEPS fixture keeps one
// source of truth: change the fixture and the aggregate follows.
const memberOf = (o) => (o && o['hydra:member']) || [];
const relName = (r) => (Array.isArray(r) ? (r[0] || {}).name : (r || {}).name) || '';
const statusOf = (s) => (s.queueStatus && s.queueStatus.itemValue) || s.queueStatus || '';

function aggregateSteps() {
  const by = new Map();
  memberOf(STEPS).forEach((s) => {
    const device = relName(s.ztpfDevices);
    const grp = relName(s.ztpfRunGroups) || s.ztpfGroup || '';
    const status = statusOf(s);
    if (!device) return;
    const key = device + '|' + grp + '|' + status;
    const row = by.get(key) || { device, grp, status, secs: 0, newest: '', total: 0 };
    row.total += 1;
    row.secs += Number(s.stepTimeSeconds) || 0;
    // max(createDate) comes back as a datetime STRING from the platform, and
    // the widget compares it as one -- so emit a string here too, ordered the
    // same way the epoch is.
    const stamp = new Date((Number(s.createDate) || 0) * 1000).toISOString()
      .replace('T', ' ').replace('Z', '');
    if (stamp > row.newest) row.newest = stamp;
    by.set(key, row);
  });
  return { 'hydra:member': [...by.values()] };
}

function failedSteps() {
  const m = memberOf(STEPS).filter((s) => statusOf(s) === 'Fail');
  return { 'hydra:member': m, 'hydra:totalItems': m.length };
}

const STEP_AGG = aggregateSteps();
const STEP_FAILS = failedSteps();

async function resolveId(request) {
  const resp = await request.get(`${HARNESS}/_fsr/widgets`);
  const data = await resp.json();
  const w = (data.widgets || []).find((x) => x.name === 'ztpRunReport');
  if (!w) throw new Error('ztpRunReport not discovered by the harness');
  return w.id;
}

test.describe('ztpRunReport', () => {
  let id;
  test.beforeAll(async ({ request }) => { id = await resolveId(request); });

  async function mount(page, config) {
    const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    // Order matters: the steps route is registered first because
    // '**/api/3/ztpf_devices**' would otherwise also match nothing here, but
    // keeping the most specific paths first makes the intent obvious.
    // One URL, two different questions -- branch on the body exactly as the
    // platform does, or the aggregate and the failures slice get crossed.
    await page.route('**/api/query/ztpf_device_automation_steps**', (r) => {
      let body = {};
      try { body = JSON.parse(r.request().postData() || '{}'); } catch (e) { /* treat as records */ }
      return r.fulfill(json(body.aggregates && body.aggregates.length ? STEP_AGG : STEP_FAILS));
    });
    await page.route('**/api/query/ztpf_run_groups**', (r) => r.fulfill(json(GROUPS)));
    await page.route('**/api/query/ztpf_devices**', (r) => r.fulfill(json(DEVICES)));
    await page.addInitScript((args) => {
      localStorage.setItem('harness.widget', args.widgetId);
      localStorage.setItem('harness.ctx', 'dashboard');
      localStorage.setItem('harness:config:' + args.widgetId, JSON.stringify(args.config));
    }, { widgetId: id, config: config || {} });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForRender(page);
    await expect(page.getByTestId('rr-body')).toBeVisible();
  }

  test('mounts and renders the fleet with no controller error', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('ztp-run-report-root')).toBeVisible();
    await expect(page.getByTestId('kpi-devices')).toHaveText('4');
    // One device failed in the CURRENT run. The device whose failure is in the
    // PREVIOUS run must not be counted under the default scope.
    await expect(page.getByTestId('kpi-devices-failed')).toContainText('1');
    // The report's unit of success is the DEVICE. The step-level rate is still
    // computed (the drill-down and the CSV use it) but it is deliberately not
    // on the headline strip: a fleet can complete most of its steps and still
    // have onboarded nothing.
    await expect(page.getByTestId('kpi-device-rate')).toContainText('%');
    await expect(page.getByTestId('rr-headline-text')).toContainText('1 of 4');
    await expect(page.getByTestId('rr-truncated')).toHaveCount(0);
  });

  test('scope=all brings the previous run back into the totals', async ({ page }) => {
    await mount(page, { scope: 'all' });
    await expect(page.getByTestId('kpi-devices-failed')).toContainText('2');
    await expect(page.getByTestId('rr-headline-text')).toContainText('2 of 4');
  });

  test('the failures callout names the step and the platform message', async ({ page }) => {
    await mount(page);
    const callout = page.getByTestId('rr-failed-callout');
    await expect(callout).toBeVisible();
    await expect(callout).toContainText('fgt-branch-02');
    await expect(callout).toContainText('Get Port Details');
    await expect(callout).toContainText('No Output Status Template');
    await expect(page.getByTestId('rr-no-failures')).toHaveCount(0);
  });

  test('the donut draws real arcs, not an empty svg', async ({ page }) => {
    await mount(page);
    // The full-ring branch is the one that regresses silently: a single status
    // covering 100% collapses to a zero-length path if drawn as one arc.
    const paths = page.locator('[data-testid="rr-donut"] svg path');
    expect(await paths.count()).toBeGreaterThan(0);
    for (const d of await paths.evaluateAll((ns) => ns.map((n) => n.getAttribute('d')))) {
      expect(d).toBeTruthy();
      expect(d).not.toMatch(/NaN/);
      expect(d.length).toBeGreaterThan(20);
    }
  });

  test('per-device bars render one row per visible device', async ({ page }) => {
    await mount(page);
    await expect(page.locator('[data-testid="rr-bars"] .bar-row')).toHaveCount(4);
  });

  test('the failed KPI card filters the table to the failing device', async ({ page }) => {
    await mount(page);
    await page.getByTestId('kpi-devices-failed').click();
    const rows = page.locator('[data-testid="rr-device-table"] tbody tr.dev-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('fgt-branch-02');
    await page.getByTestId('rr-clear').click();
    await expect(rows).toHaveCount(4);
  });

  test('search reaches into failure text, not just the device row', async ({ page }) => {
    await mount(page);
    await page.getByTestId('rr-search').fill('No Output Status');
    const rows = page.locator('[data-testid="rr-device-table"] tbody tr.dev-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('fgt-branch-02');
  });

  test('a device row expands to its detail', async ({ page }) => {
    await mount(page);
    const rows = page.locator('[data-testid="rr-device-table"] tbody tr.dev-row');
    await rows.filter({ hasText: 'fgt-branch-02' }).first().click();
    await expect(page.locator('tr.fail-detail').first()).toBeVisible();
    await expect(page.locator('tr.fail-detail').first()).toContainText('Get Port Details');
  });

  test('the run-group table joins failures onto a 100%-complete group', async ({ page }) => {
    await mount(page);
    const table = page.getByTestId('rr-group-table');
    await expect(table).toBeVisible();
    // The module's own rollup says 100% complete; the failure count comes from
    // the step records. A group can be both.
    const row = table.locator('tbody tr').first();
    await expect(row).toContainText('100%');
    await expect(row).toContainText('ztpf-1787603831-118');
  });

  test('CSV export downloads the filtered device set', async ({ page }) => {
    await mount(page);
    await page.getByTestId('kpi-devices-failed').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('rr-csv-devices').click()
    ]);
    expect(download.suggestedFilename()).toMatch(/^ztp-devices-\d{8}-\d{4}\.csv$/);
    const stream = await download.createReadStream();
    const body = await new Promise((res, rej) => {
      let s = ''; stream.on('data', (c) => { s += c; });
      stream.on('end', () => res(s)); stream.on('error', rej);
    });
    const lines = body.trim().split('\r\n');
    expect(lines[0]).toContain('Device');
    expect(lines).toHaveLength(2);              // header + the one filtered device
    expect(lines[1]).toContain('fgt-branch-02');
  });

  test('the failures CSV quotes a message so one failure stays one row', async ({ page }) => {
    await mount(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('rr-csv-failures').click()
    ]);
    const stream = await download.createReadStream();
    const body = await new Promise((res, rej) => {
      let s = ''; stream.on('data', (c) => { s += c; });
      stream.on('end', () => res(s)); stream.on('error', rej);
    });
    expect(body.trim().split('\r\n')).toHaveLength(2);
    expect(body).toContain('No Output Status Template');
  });

  test('PDF opens a printable report window carrying the failures', async ({ page, context }) => {
    await mount(page);
    // Stub print() before the click: an unhandled print dialog blocks the page
    // and every later action in this spec would time out.
    await context.addInitScript(() => { window.print = () => { window.__printed = true; }; });
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByTestId('rr-pdf').click()
    ]);
    await popup.waitForLoadState('domcontentloaded');
    const text = await popup.locator('body').innerText();
    expect(text).toContain('ZTP Run Report');
    expect(text).toContain('Get Port Details');
    expect(text).toContain('fgt-branch-01');
    // The report must carry its charts inline -- the popup is a fresh document
    // with no access to this page's scripts.
    expect(await popup.locator('svg path').count()).toBeGreaterThan(0);
    expect(await popup.locator('script').count()).toBe(0);
    await popup.close();
  });

  // -------------------------------------------------------------------------
  // Three layouts. These render each one in a real browser, because the whole
  // point of the feature is that the OTHER two are reachable -- a switcher
  // that flips a scope flag while only one body is ever wired up would pass
  // every unit test and show an empty widget.
  // -------------------------------------------------------------------------
  test('the switcher moves between all three layouts', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('rr-layout-body-answer')).toBeVisible();
    await expect(page.getByTestId('rr-device-table')).toBeVisible();

    await page.getByTestId('rr-layout-console').click();
    await expect(page.getByTestId('rr-layout-body-console')).toBeVisible();
    await expect(page.getByTestId('rr-layout-body-answer')).toHaveCount(0);

    await page.getByTestId('rr-layout-grid').click();
    await expect(page.getByTestId('rr-layout-body-grid')).toBeVisible();
    await expect(page.getByTestId('rr-layout-body-console')).toHaveCount(0);

    await page.getByTestId('rr-layout-answer').click();
    await expect(page.getByTestId('rr-layout-body-answer')).toBeVisible();
  });

  test('console shows one rail row per device and a detail pane for the selected one', async ({ page }) => {
    await mount(page);
    await page.getByTestId('rr-layout-console').click();
    await expect(page.getByTestId('rr-rail-row')).toHaveCount(4);
    // The default selection is the device that needs attention, not row one.
    const detail = page.getByTestId('rr-detail');
    await expect(detail).toBeVisible();
    await expect(detail).toContainText('fgt-branch-02');
    await expect(page.getByTestId('rr-detail-timeline')).toContainText('Get Port Details');

    // Selecting another device re-points the pane.
    await page.getByTestId('rr-rail-row').nth(1).click();
    await expect(page.getByTestId('rr-detail')).toBeVisible();
  });

  test('grid draws one card per device, each with a step ribbon', async ({ page }) => {
    await mount(page);
    await page.getByTestId('rr-layout-grid').click();
    const cards = page.getByTestId('rr-dev-card');
    await expect(cards).toHaveCount(4);
    // The ribbon is the run's shape -- a card with no cells is a dead card.
    expect(await cards.first().locator('.c-ribbon i').count()).toBeGreaterThan(0);
    await expect(cards.first()).toContainText('fgt-branch-02');
  });

  test('the shared filter reaches every layout, not just the table', async ({ page }) => {
    await mount(page);
    await page.getByTestId('rr-search').fill('fgt-branch-02');
    await page.getByTestId('rr-layout-grid').click();
    await expect(page.getByTestId('rr-dev-card')).toHaveCount(1);
    await page.getByTestId('rr-layout-console').click();
    await expect(page.getByTestId('rr-rail-row')).toHaveCount(1);
  });

  test('the headline states the verdict and jumps to the failing device', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('rr-headline')).toBeVisible();
    await expect(page.getByTestId('rr-headline-text')).toContainText('failed to onboard');
    await page.getByTestId('rr-headline-cta').click();
    await expect(page.getByTestId('rr-layout-body-console')).toBeVisible();
    await expect(page.getByTestId('rr-detail')).toContainText('fgt-branch-02');
  });
});
