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

// ---- the FACT CUBE, and the per-run step list -------------------------
// The board's filter panel, its summary and its run bars are all folds of one
// aggregate grouped by (run, device, action, queueStatus, outputStatus).
//
// `ztpfAutomationActions` and `outputStatus` are SYNTHESISED here rather than
// written into the captured fixture, the same way recordTags are below: the
// capture is a record of what one appliance actually returned and
// `fixtures:audit --strict` is entitled to hold it to that. Both fields are
// real on the live box -- `outputStatus` is the picklist reading "OK" or
// "Exceptions Found", which is NOT the same axis as queueStatus (a step can
// be Complete and still have found something) -- and this reproduces their
// shape without editing the capture.
const actionOf = (s) => relName(s.ztpfAutomationActions) || s.triggerKey || '(none)';
const exceptionOf = (s) => (s.outputStatus && s.outputStatus.itemValue) ||
  (statusOf(s) === 'Fail' ? 'Exceptions Found' : 'OK');

function factCube() {
  const by = new Map();
  memberOf(STEPS).forEach((s) => {
    const grp = relName(s.ztpfRunGroups) || s.ztpfGroup || '';
    const device = relName(s.ztpfDevices);
    if (!device || !grp) return;
    const row = { grp, device, action: actionOf(s), status: statusOf(s),
                  exception: exceptionOf(s) };
    const key = [row.grp, row.device, row.action, row.status, row.exception].join('|');
    const got = by.get(key) || Object.assign({ secs: 0, n: 0 }, row);
    got.n += 1;
    got.secs += Number(s.stepTimeSeconds) || 0;
    by.set(key, got);
  });
  return { 'hydra:member': [...by.values()] };
}
const FACTS = factCube();

// One run's steps, as the aggregate the expand fetches.
function stepsForGroup(names) {
  const want = [].concat(names || []);
  const m = memberOf(STEPS)
    .filter((s) => want.indexOf(relName(s.ztpfRunGroups) || s.ztpfGroup) !== -1)
    .map((s) => ({
      device: relName(s.ztpfDevices), stepNumber: s.stepNumber, step: s.name,
      action: actionOf(s), status: statusOf(s), exception: exceptionOf(s),
      secs: Number(s.stepTimeSeconds) || 0
    }));
  return { 'hydra:member': m, 'hydra:totalItems': m.length };
}

// The RUNS layout's third level fetches one device's own steps on demand,
// filtered `ztpfDevices.name in [name]`. Same fixture, sliced the way the
// server would slice it.
function stepsForDevices(names) {
  const want = [].concat(names || []);
  const m = memberOf(STEPS).filter((s) => want.indexOf(relName(s.ztpfDevices)) !== -1);
  return { 'hydra:member': m, 'hydra:totalItems': m.length };
}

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

  // Every spec below states the layout it is about. `mount(page)` with no
  // config would silently ride on whatever the current default is, and the
  // default is exactly what this change moved.
  async function mountAnswer(page, config) {
    return mount(page, Object.assign({ layout: 'answer' }, config || {}));
  }

  // The six filter axes are behind a Filters toggle -- they are the widest
  // thing on the page and most sessions narrow once, so the panel is shut on
  // arrival. Any spec that asserts ON an axis has to open it first.
  async function openFilters(page) {
    const panel = page.getByTestId('rr-facets');
    if (await panel.count() && await panel.isVisible()) return panel;
    await page.getByTestId('rr-filter-toggle').click();
    await expect(panel).toBeVisible();
    return panel;
  }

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
      if (body.aggregates && body.aggregates.length) {
        // Three different aggregates share this URL, told apart by their
        // aliases exactly as a reader would tell them apart. Serving one
        // answer to all three would hand the filter panel rows with no action
        // and no exception column, and quietly prove every facet empty.
        const alias = body.aggregates.map((a) => a.alias);
        if (alias.indexOf('stepNumber') !== -1) {
          const byGroup = (body.filters || [])
            .filter((f) => f.field === 'ztpfRunGroups.name')[0];
          return r.fulfill(json(stepsForGroup(byGroup && byGroup.value)));
        }
        if (alias.indexOf('exception') !== -1) return r.fulfill(json(FACTS));
        return r.fulfill(json(STEP_AGG));
      }
      // THREE reads share this URL now. A per-device filter is the lazy phase
      // fetch; anything else is the failures-only slice.
      const byDevice = (body.filters || []).filter((f) => f.field === 'ztpfDevices.name')[0];
      if (byDevice) return r.fulfill(json(stepsForDevices(byDevice.value)));
      return r.fulfill(json(STEP_FAILS));
    });
    // Tags are injected here rather than written into the captured fixtures:
    // the capture is a record of what one appliance actually returned, and
    // `fixtures:audit --strict` is entitled to hold it to that. The live box
    // does carry recordTags on both modules (a wave on the run, kit type on
    // the device) -- this reproduces that shape without editing the capture.
    const tagged = (doc, tags) => ({
      'hydra:member': memberOf(doc).map((m, i) => Object.assign({}, m,
        { recordTags: tags[i % tags.length] })),
      'hydra:totalItems': memberOf(doc).length
    });
    const EMPTY = { 'hydra:member': [], 'hydra:totalItems': 0 };
    const groupsDoc = (config && config.__noGroups) ? EMPTY
      : (config && config.__tags) ? tagged(GROUPS, [['wave006'], ['wave04']]) : GROUPS;
    const devicesDoc = config && config.__tags
      ? tagged(DEVICES, [['edge'], ['core'], ['edge'], []]) : DEVICES;
    await page.route('**/api/query/ztpf_run_groups**', (r) => r.fulfill(json(groupsDoc)));
    await page.route('**/api/query/ztpf_devices**', (r) => r.fulfill(json(devicesDoc)));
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
    await mountAnswer(page);
    await expect(page.getByTestId('ztp-run-report-root')).toBeVisible();
    await expect(page.getByTestId('kpi-devices')).toHaveText('4');
    // One device failed in the CURRENT run. The device whose failure is in the
    // PREVIOUS run must not be counted under the default scope.
    await expect(page.getByTestId('kpi-devices-failed')).toContainText('1');
    // The report's unit of success is the DEVICE. The step-level rate is still
    // computed (the drill-down and the CSV use it) but it is deliberately not
    // on the headline strip: a fleet can complete most of its steps and still
    // have upgraded nothing.
    await expect(page.getByTestId('kpi-device-rate')).toContainText('%');
    await expect(page.getByTestId('rr-headline-text')).toContainText('1 of 4');
    await expect(page.getByTestId('rr-truncated')).toHaveCount(0);
  });

  test('scope=all brings the previous run back into the totals', async ({ page }) => {
    await mountAnswer(page, { scope: 'all' });
    await expect(page.getByTestId('kpi-devices-failed')).toContainText('2');
    await expect(page.getByTestId('rr-headline-text')).toContainText('2 of 4');
  });

  test('the failures callout names the step and the platform message', async ({ page }) => {
    await mountAnswer(page);
    const callout = page.getByTestId('rr-failed-callout');
    await expect(callout).toBeVisible();
    await expect(callout).toContainText('fgt-branch-02');
    await expect(callout).toContainText('Get Port Details');
    await expect(callout).toContainText('No Output Status Template');
    await expect(page.getByTestId('rr-no-failures')).toHaveCount(0);
  });

  test('the donut draws real arcs, not an empty svg', async ({ page }) => {
    await mountAnswer(page);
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
    await mountAnswer(page);
    await expect(page.locator('[data-testid="rr-bars"] .bar-row')).toHaveCount(4);
  });

  test('the failed KPI card filters the table to the failing device', async ({ page }) => {
    await mountAnswer(page);
    await page.getByTestId('kpi-devices-failed').click();
    const rows = page.locator('[data-testid="rr-device-table"] tbody tr.dev-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('fgt-branch-02');
    await page.getByTestId('rr-clear').click();
    await expect(rows).toHaveCount(4);
  });

  test('search reaches into failure text, not just the device row', async ({ page }) => {
    await mountAnswer(page);
    await page.getByTestId('rr-search').fill('No Output Status');
    const rows = page.locator('[data-testid="rr-device-table"] tbody tr.dev-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('fgt-branch-02');
  });

  test('a device row expands to its detail', async ({ page }) => {
    await mountAnswer(page);
    const rows = page.locator('[data-testid="rr-device-table"] tbody tr.dev-row');
    await rows.filter({ hasText: 'fgt-branch-02' }).first().click();
    await expect(page.locator('tr.fail-detail').first()).toBeVisible();
    await expect(page.locator('tr.fail-detail').first()).toContainText('Get Port Details');
  });

  test('the run-group table joins failures onto a 100%-complete group', async ({ page }) => {
    await mountAnswer(page);
    const table = page.getByTestId('rr-group-table');
    await expect(table).toBeVisible();
    // The module's own rollup says 100% complete; the failure count comes from
    // the step records. A group can be both.
    const row = table.locator('tbody tr').first();
    await expect(row).toContainText('100%');
    await expect(row).toContainText('ztpf-1787603831-118');
  });

  test('CSV export downloads the filtered device set', async ({ page }) => {
    await mountAnswer(page);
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
    await mountAnswer(page);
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
    await mountAnswer(page);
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
  test('the switcher moves between all four layouts', async ({ page }) => {
    await mountAnswer(page);
    await expect(page.getByTestId('rr-layout-body-answer')).toBeVisible();
    await expect(page.getByTestId('rr-device-table')).toBeVisible();

    await page.getByTestId('rr-layout-console').click();
    await expect(page.getByTestId('rr-layout-body-console')).toBeVisible();
    await expect(page.getByTestId('rr-layout-body-answer')).toHaveCount(0);

    await page.getByTestId('rr-layout-grid').click();
    await expect(page.getByTestId('rr-layout-body-grid')).toBeVisible();
    await expect(page.getByTestId('rr-layout-body-console')).toHaveCount(0);

    await page.getByTestId('rr-layout-groups').click();
    await expect(page.getByTestId('rr-layout-body-groups')).toBeVisible();
    await expect(page.getByTestId('rr-layout-body-grid')).toHaveCount(0);

    await page.getByTestId('rr-layout-answer').click();
    await expect(page.getByTestId('rr-layout-body-answer')).toBeVisible();
  });

  test('console shows one rail row per device and a detail pane for the selected one', async ({ page }) => {
    await mountAnswer(page);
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
    await mountAnswer(page);
    await page.getByTestId('rr-layout-grid').click();
    const cards = page.getByTestId('rr-dev-card');
    await expect(cards).toHaveCount(4);
    // The ribbon is the run's shape -- a card with no cells is a dead card.
    expect(await cards.first().locator('.c-ribbon i').count()).toBeGreaterThan(0);
    await expect(cards.first()).toContainText('fgt-branch-02');
  });

  test('the shared filter reaches every layout, not just the table', async ({ page }) => {
    await mountAnswer(page);
    await page.getByTestId('rr-search').fill('fgt-branch-02');
    await page.getByTestId('rr-layout-grid').click();
    await expect(page.getByTestId('rr-dev-card')).toHaveCount(1);
    await page.getByTestId('rr-layout-console').click();
    await expect(page.getByTestId('rr-rail-row')).toHaveCount(1);
  });

  test('the headline states the verdict and jumps to the failing device', async ({ page }) => {
    await mountAnswer(page);
    await expect(page.getByTestId('rr-headline')).toBeVisible();
    await expect(page.getByTestId('rr-headline-text')).toContainText('devices failed');
    await page.getByTestId('rr-headline-cta').click();
    await expect(page.getByTestId('rr-layout-body-console')).toBeVisible();
    await expect(page.getByTestId('rr-detail')).toContainText('fgt-branch-02');
  });

  // -------------------------------------------------------------------------
  // RUNS layout -- the default. Run group -> STEPS, in a real DOM.
  //
  // Two levels, not three. The old shape put a device level in between, which
  // cost a click and a request per device to reach the steps -- and the step
  // row names its device anyway. The fixture fleet is shaped for this: the
  // newest run carries four devices in four different states and reports 100%
  // step completion while one of its steps has failed.
  // -------------------------------------------------------------------------
  const NEWEST = 'ztpf-1787603831-118';

  test('opens on the runs view with the newest run already expanded', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('rr-layout-body-groups')).toBeVisible();
    await expect(page.getByTestId('rr-layout-body-answer')).toHaveCount(0);
    await expect(page.getByTestId('rr-run')).toHaveCount(2);
    // Newest first, and open without a click -- the run someone just
    // dispatched is the reason they opened the page.
    const first = page.getByTestId('rr-run').first();
    await expect(first).toContainText(NEWEST);
    await expect(first.getByTestId('rr-run-body')).toBeVisible();
  });

  test('the progress bar counts STEPS, and the verdict does not follow it', async ({ page }) => {
    await mount(page);
    const first = page.getByTestId('rr-run').first();
    // Steps complete over total steps, and the denominator is whichever is
    // LARGER -- the run's declared totalSteps or the steps actually reported.
    // This fixture's run record declares 6 while carrying 24 (4 devices x 6),
    // which is exactly why it cannot simply be trusted: a declared total
    // smaller than the reported one draws a bar past its own end.
    await expect(first).toContainText('14/24 steps');
    await expect(first).toContainText('58%');
    // A run that is most of the way through and has failed a step is not a
    // healthy run at 58%, and the verdict says so.
    await expect(first.getByTestId('rr-run-verdict').first()).toContainText('Failed');
    await expect(first).toContainText('1 failed');
    await expect(first).toContainText('1 exc');
  });

  test('an expanded run lists every step, with the six columns that matter', async ({ page }) => {
    await mount(page);
    const run = page.getByTestId('rr-run').first();
    const steps = run.getByTestId('rr-step');
    await expect(steps.first()).toBeVisible();
    // Device name + step name + automation action + status + exception +
    // time, on one row. That is the whole reason the device level went away.
    const first = steps.first();
    await expect(first.getByTestId('rr-step-device')).toBeVisible();
    await expect(first.getByTestId('rr-step-action')).toBeVisible();
    await expect(first.getByTestId('rr-step-status')).toBeVisible();
    await expect(first.getByTestId('rr-step-exception')).toBeVisible();
    await expect(run).toContainText('Add device to DeviceDB');
    // The failure is in the list, marked, with no second click to reach it.
    const bad = run.locator('[data-testid="rr-step"].bad');
    await expect(bad).toHaveCount(1);
    await expect(bad).toContainText('Fail');
  });

  test('clicking a step cell filters by it, both ways', async ({ page }) => {
    // Reading a step list and then hunting for the matching chip above is the
    // same drill-down done twice.
    await mount(page);
    const run = page.getByTestId('rr-run').first();
    const before = await run.getByTestId('rr-step').count();
    await run.locator('[data-testid="rr-step"].bad')
      .getByTestId('rr-step-status').click();
    await expect(run.getByTestId('rr-step')).toHaveCount(1);
    await expect(run.getByTestId('rr-steps-hidden'))
      .toContainText('hidden by the current filters');
    await page.getByTestId('rr-clear').click();
    await expect(run.getByTestId('rr-step')).toHaveCount(before);
  });

  test('phases are fetched lazily -- nothing extra until a device is opened', async ({ page }) => {
    // Observed with page.on, NOT another page.route: a second route handler on
    // the same glob takes precedence over mount's (Playwright matches the most
    // recently registered first), so the spy would have to re-serve every
    // response itself just to count them.
    const bodies = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && /ztpf_device_automation_steps/.test(req.url())) {
        try { bodies.push(JSON.parse(req.postData() || '{}')); } catch (e) { bodies.push({}); }
      }
    });
    // Prefetch OFF: this pins the ON-DEMAND path, the request the click makes.
    // Prefetch warms the same cache first by default and has its own test.
    await mount(page, { prefetchDevices: 0, autoExpandGroups: 0 });
    // The load is the device/status aggregate, the FACT CUBE and the failures
    // slice. The run rows, their bars and every filter chip came out of those
    // -- no per-run request until something is opened.
    expect(bodies).toHaveLength(3);

    const run = page.getByTestId('rr-run').first();
    await run.getByTestId('rr-run-head').click();
    await expect(run.getByTestId('rr-step').first()).toBeVisible();
    expect(bodies).toHaveLength(4);
    // ONE request for the whole run, and `in`, never `eq` -- `eq` on a
    // relation is silently ignored and would return the whole step table.
    expect(bodies[3].filters[0]).toMatchObject(
      { field: 'ztpfRunGroups.name', operator: 'in' });
    // Re-opening is free.
    await run.getByTestId('rr-run-head').click();
    await run.getByTestId('rr-run-head').click();
    await expect(run.getByTestId('rr-step').first()).toBeVisible();
    expect(bodies).toHaveLength(4);
  });

  test('the run row deep-links to its own record', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('rr-run').first().getByTestId('rr-run-link'))
      .toHaveAttribute('href', '/modules/view-panel/ztpf_run_groups/rg-uuid-1');
  });

  test('clicking a deep link does not also collapse the row it sits on', async ({ page, context }) => {
    // The link really navigates, and /modules/... is a PLATFORM route the
    // hermetic tier has no snapshot for -- left unstubbed it reaches the proxy
    // and fails the whole run in globalTeardown. What is under test is the
    // click, not what FortiSOAR would render.
    await context.route('**/modules/view-panel/**', (r) =>
      r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>record</body></html>' }));
    await mount(page);
    const run = page.getByTestId('rr-run').first();
    await expect(run.getByTestId('rr-step').first()).toBeVisible();

    const opened = context.waitForEvent('page');
    await run.getByTestId('rr-run-link').click();
    const tab = await opened;
    await tab.close();
    // The step list is still open: the link stopped the row's own handler.
    await expect(run.getByTestId('rr-step').first()).toBeVisible();
  });

  test('a run collapses and re-expands from its header', async ({ page }) => {
    await mount(page);
    const run = page.getByTestId('rr-run').first();
    await run.getByTestId('rr-run-head').click();
    await expect(run.getByTestId('rr-run-body')).toHaveCount(0);
    await run.getByTestId('rr-run-head').click();
    await expect(run.getByTestId('rr-run-body')).toBeVisible();
  });

  test('search narrows the run list to the runs that contain the match', async ({ page }) => {
    await mount(page);
    await page.getByTestId('rr-search').fill('fgt-branch-03');
    await expect(page.getByTestId('rr-run')).toHaveCount(1);
    await expect(page.getByTestId('rr-run').first())
      .toContainText('fgt-branch-03');
  });

  test('the runs view does not repeat the run-group table under itself', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('rr-group-table')).toHaveCount(0);
    await page.getByTestId('rr-layout-answer').click();
    await expect(page.getByTestId('rr-group-table')).toBeVisible();
  });

  test('CSV: runs exports a row per device per run', async ({ page }) => {
    await mount(page);
    const dl = page.waitForEvent('download');
    await page.getByTestId('rr-csv-runs').click();
    const file = await dl;
    const stream = await file.createReadStream();
    let text = '';
    for await (const chunk of stream) text += chunk;
    const lines = text.trim().split('\r\n');
    expect(lines[0]).toMatch(/^Run group,Created,Device/);
    expect(lines).toHaveLength(6);          // 4 devices in one run + 1 in the other + header
    expect(text).toContain(NEWEST);
    expect(text).toContain('fgt-branch-02');
  });

  // -------------------------------------------------------------------------
  // The refresh must be SEAMLESS. This is the only place it can be proved:
  // "the page flashed" is a DOM-teardown event, and every unit test in the
  // suite passed while it was happening. A MutationObserver watching for the
  // body and the run rows being REMOVED is the direct measurement.
  // -------------------------------------------------------------------------
  async function watchRemovals(page) {
    await page.evaluate(() => {
      window.__removed = [];
      const root = document.querySelector('[data-testid="ztp-run-report-root"]');
      new MutationObserver((muts) => {
        for (const m of muts) {
          for (const n of m.removedNodes) {
            if (n.nodeType !== 1) continue;
            const t = n.getAttribute && n.getAttribute('data-testid');
            if (t) window.__removed.push(t);
            n.querySelectorAll && n.querySelectorAll('[data-testid]').forEach(
              (c) => window.__removed.push(c.getAttribute('data-testid')));
          }
        }
      }).observe(root, { childList: true, subtree: true });
    });
  }

  async function backgroundRefresh(page) {
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="ztp-run-report-root"]');
      const sc = window.angular.element(el).scope();
      sc.$apply(() => sc.load({ background: true }));
    });
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="ztp-run-report-root"]');
      return !window.angular.element(el).scope().refreshing;
    });
  }

  test('a background refresh never tears the page down', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('rr-run-body').first()).toBeVisible();
    await watchRemovals(page);
    await backgroundRefresh(page);

    const removed = await page.evaluate(() => window.__removed);
    // Not "fewer removals" -- NONE. The data did not change, so nothing on the
    // page had any reason to be destroyed and rebuilt.
    expect(removed).toEqual([]);
    await expect(page.getByTestId('rr-body')).toBeVisible();
    await expect(page.getByTestId('rr-loading')).toHaveCount(0);
  });

  test('the run rows are the SAME DOM nodes after a refresh', async ({ page }) => {
    await mount(page);
    const row = page.getByTestId('rr-run').first();
    await row.evaluate((el) => { el.dataset.marked = 'yes'; });
    await backgroundRefresh(page);
    // A rebuilt row would be a fresh element with no marker -- this is what
    // `track by` buys, and the reason the flash happened without it.
    await expect(page.getByTestId('rr-run').first()).toHaveAttribute('data-marked', 'yes');
  });

  test('an open step list stays open and keeps its nodes through a refresh', async ({ page }) => {
    await mount(page);
    const run = page.getByTestId('rr-run').first();
    const step = run.getByTestId('rr-step').first();
    await expect(step).toBeVisible();
    await step.evaluate((el) => { el.dataset.marked = 'yes'; });

    await watchRemovals(page);
    await backgroundRefresh(page);
    await expect(run.getByTestId('rr-step').first()).toBeVisible();
    await expect(run.getByTestId('rr-step').first()).toHaveAttribute('data-marked', 'yes');
    await expect(page.getByTestId('rr-steps-loading')).toHaveCount(0);
    expect(await page.evaluate(() => window.__removed)).toEqual([]);
  });

  test('the only thing that moves is the timestamp dimming', async ({ page }) => {
    await mount(page);
    const when = page.getByTestId('rr-generated');
    const box = await when.boundingBox();
    await backgroundRefresh(page);
    const after = await when.boundingBox();
    // Same position and size: a "refreshing..." node inserted here would
    // reflow the header on every tick, which is the flash in miniature.
    expect(after.x).toBeCloseTo(box.x, 0);
    expect(after.width).toBeCloseTo(box.width, 0);
  });

  test('a device in the open run is prefetched, so the first drill-down is instant', async ({ page }) => {
    const phaseReqs = [];
    page.on('request', (req) => {
      if (req.method() !== 'POST') return;
      if (!/ztpf_device_automation_steps/.test(req.url())) return;
      let b = {};
      try { b = JSON.parse(req.postData() || '{}'); } catch (e) { /* ignore */ }
      if ((b.filters || []).some((f) => f.field === 'ztpfDevices.name')) phaseReqs.push(b);
    });
    // The Runs view has no device level to warm -- it expands straight to the
    // steps -- so the prefetch lives in the layouts that still drill by
    // device. Booting into the default layout would only prove that a
    // deliberately skipped prefetch does not happen.
    await mount(page, { layout: 'console' });
    // Warmed before any click, failing device first.
    await expect.poll(() => phaseReqs.length).toBeGreaterThan(0);
    expect(phaseReqs[0].filters[0].value).toEqual(['fgt-branch-02']);

    const before = phaseReqs.length;
    await page.getByTestId('rr-layout-groups').click();
    await page.getByTestId('rr-layout-console').click();
    // Instant: nothing re-fetched by the round trip, and no spinner drawn.
    await expect(page.getByTestId('rr-phases-loading')).toHaveCount(0);
    expect(phaseReqs).toHaveLength(before);
  });

  // -------------------------------------------------------------------------
  // TAGS
  // -------------------------------------------------------------------------
  test('tags appear on the run row and as their own filter axis', async ({ page }) => {
    // Tags are how this fleet is organised, so they have to be legible on the
    // run row itself -- not one level down, and not only in a filter panel.
    await mount(page, { __tags: true, range: 'all', autoExpandGroups: 0 });
    await openFilters(page);

    const axis = page.getByTestId('rr-facet-tag');
    await expect(axis).toBeVisible();
    await expect(axis).toContainText('wave006');
    // The run's OWN tag is on the run row.
    await expect(page.getByTestId('rr-run-tag-wave006')).toBeVisible();

    const runsBefore = await page.getByTestId('rr-run').count();
    expect(runsBefore).toBeGreaterThan(1);

    await axis.getByRole('button', { name: /wave006/ }).first().click();
    await expect(page.getByTestId('rr-run')).toHaveCount(1);
    await expect(page.getByTestId('rr-run').getByTestId('rr-run-tag-wave006')).toBeVisible();

    await page.getByTestId('rr-facet-tag-clear').click();
    await expect(page.getByTestId('rr-run')).toHaveCount(runsBefore);
  });

  test('the filter panel is shut on arrival, and the toggle says so', async ({ page }) => {
    // The six axes cost a couple of hundred pixels above the list. The whole
    // point of the toggle is that the run list starts higher up the tile.
    await mount(page, { range: 'all' });
    await expect(page.getByTestId('rr-facets')).toHaveCount(0);

    const toggle = page.getByTestId('rr-filter-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    // The list sits where the panel would otherwise have pushed it.
    const shutTop = (await page.getByTestId('rr-run').first().boundingBox()).y;
    await toggle.click();
    await expect(page.getByTestId('rr-facets')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const openTop = (await page.getByTestId('rr-run').first().boundingBox()).y;
    expect(openTop).toBeGreaterThan(shutTop);

    await toggle.click();
    await expect(page.getByTestId('rr-facets')).toHaveCount(0);
  });

  test('a shut panel still declares how many filters are active', async ({ page }) => {
    // The one state a filter panel must never reach is narrowing the list
    // invisibly. Closing the panel over an active axis has to keep saying so.
    await mount(page, { range: 'all' });
    const toggle = page.getByTestId('rr-filter-toggle');
    await expect(toggle).not.toContainText(/\d/);

    await openFilters(page);
    await page.getByTestId('rr-facet-status')
      .getByRole('button', { name: /^Fail/ }).first().click();
    await expect(toggle).toContainText('1');

    const narrowed = await page.getByTestId('rr-run').count();
    await toggle.click();                       // shut it over the live filter
    await expect(page.getByTestId('rr-facets')).toHaveCount(0);
    await expect(toggle).toContainText('1');    // the count survives the close
    await expect(page.getByTestId('rr-run')).toHaveCount(narrowed);
    // and the escape hatch is still on screen without reopening the panel
    await expect(page.getByTestId('rr-clear')).toBeVisible();
  });

  test('an axis with no values stays away entirely', async ({ page }) => {
    // An empty band above the list is worse than no band, and a chip that
    // selects nothing is worse than an absent chip.
    await mount(page, { range: 'all' });
    await expect(page.getByTestId('rr-facet-tag')).toHaveCount(0);
    await expect(page.getByTestId('rr-tagbar')).toHaveCount(0);
  });

  // -------------------------------------------------------------------------
  // THE FACET PANEL
  // -------------------------------------------------------------------------
  test('the time scale sits on a row of its own, above the facets', async ({ page }) => {
    // It is not a seventh chip: it is the question the other six are asked
    // about. Everything below is derived from the run groups inside it.
    await mount(page, { range: 'all' });
    await openFilters(page);
    const scale = page.getByTestId('rr-range');
    await expect(scale).toBeVisible();
    await expect(scale).toContainText('Time scale');
    const scaleBox = await scale.boundingBox();
    const facetBox = await page.getByTestId('rr-facets').boundingBox();
    expect(facetBox.y).toBeGreaterThan(scaleBox.y + scaleBox.height - 2);
  });

  test('every axis offers only what the current time scale contains', async ({ page }) => {
    await mount(page, { range: 'all' });
    await openFilters(page);
    for (const axis of ['group', 'device', 'action', 'status', 'exception']) {
      await expect(page.getByTestId('rr-facet-' + axis)).toBeVisible();
    }
    await expect(page.getByTestId('rr-facet-device')).toContainText('fgt-branch-02');
    await expect(page.getByTestId('rr-facet-status')).toContainText('Fail');
    await expect(page.getByTestId('rr-facet-exception')).toContainText('Exceptions Found');
  });

  test('a facet chip narrows the list and the summary together', async ({ page }) => {
    await mount(page, { range: 'all' });
    await openFilters(page);
    await expect(page.getByTestId('kpi-steps')).toContainText('30');
    await page.getByTestId('rr-facet-status')
      .getByRole('button', { name: /^Fail/ }).first().click();
    // The summary above the list describes the list, ALWAYS -- a tile that
    // keeps describing the fetch while the list describes the filter is the
    // defect this widget already shipped once, at the device level: a "0
    // failed" tile directly above a chip that had narrowed the list to a run
    // with two failures. Both runs here contain a failure, so the run COUNT
    // is unchanged; every step number above it is not.
    await expect(page.getByTestId('kpi-steps')).toContainText('2');
    await expect(page.getByTestId('kpi-steps-failed')).toContainText('2');
    await expect(page.getByTestId('kpi-progress')).toContainText('0%');
  });

  // -------------------------------------------------------------------------
  // TIME RANGE
  // -------------------------------------------------------------------------
  test('the range picker sends an ISO createDate filter, never an epoch', async ({ page }) => {
    // Live-verified: the numeric form is a 500 DriverException, so this is a
    // crash guard, not a preference.
    // Observed, not intercepted: a route registered here would be shadowed
    // by mount's own (Playwright matches most-recently-registered first).
    const bodies = [];
    await mount(page, {});
    await expect(page.getByTestId('rr-range')).toBeVisible();
    page.on('request', (req) => {
      if (!/ztpf_run_groups/.test(req.url())) return;
      try { bodies.push(JSON.parse(req.postData() || '{}')); } catch (e) { /* ignore */ }
    });

    await page.getByTestId('rr-range-30d').click();
    await expect.poll(() => bodies.length).toBeGreaterThan(0);
    const f = (bodies[bodies.length - 1].filters || [])
      .filter((x) => x.field === 'createDate')[0];
    expect(f).toBeTruthy();
    expect(f.operator).toBe('gte');
    expect(typeof f.value).toBe('string');
    expect(f.value).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test('an empty range says so and offers the way out', async ({ page }) => {
    // The default is a week; a box whose newest run is older than that would
    // otherwise show "no match" and read as broken.
    await mount(page, { __noGroups: true });
    const empty = page.getByTestId('rr-runs-empty');
    await expect(empty).toContainText('No runs in the last 7 days');
    await expect(page.getByTestId('rr-empty-widen-all')).toBeVisible();
  });

  // -------------------------------------------------------------------------
  // THE STEP QUERY IS SCOPED TO THE RUN
  // -------------------------------------------------------------------------
  test('expanding a run asks only for that run, as an aggregate', async ({ page }) => {
    // `in`, never `eq`: `eq` on a relation is SILENTLY IGNORED by the query
    // endpoint, and a filter that is ignored does not return nothing -- it
    // returns the whole table. Measurable rather than a matter of trust: an
    // `in` against a run group that does not exist returns 0 rows.
    //
    // It is an AGGREGATE and not a record page because the columns the table
    // needs -- device, action -- are RELATIONS, and a projection cannot
    // narrow one: asking for `ztpfDevices.name` drops the relation, and
    // asking for `ztpfDevices` drags the manager's whole sourceData dump
    // along. That is the 14 MB that used to freeze the tab.
    const stepBodies = [];
    await mount(page, { autoExpandGroups: 0, range: 'all' });
    page.on('request', (req) => {
      if (!/ztpf_device_automation_steps/.test(req.url())) return;
      try {
        const b = JSON.parse(req.postData() || '{}');
        if ((b.aggregates || []).some((a) => a.alias === 'stepNumber')) stepBodies.push(b);
      } catch (e) { /* ignore */ }
    });

    await page.getByTestId('rr-run-head').first().click();
    await expect(page.getByTestId('rr-step').first()).toBeVisible();

    expect(stepBodies).toHaveLength(1);
    expect(stepBodies[0].filters).toHaveLength(1);
    expect(stepBodies[0].filters[0]).toMatchObject(
      { field: 'ztpfRunGroups.name', operator: 'in' });
    expect(stepBodies[0].__selectFields).toBeUndefined();
  });
});
