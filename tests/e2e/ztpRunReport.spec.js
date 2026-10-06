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

const HARNESS = `http://localhost:${Number(process.env.E2E_BASE_PORT) || 14401}`;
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
// One named step is made to produce NO report, so "this step produced no
// report" stays distinguishable from a failed fetch in an actual browser.
const STEP_WITH_NO_REPORT = 'Diff running config';
// A report carrying the constructs the live ones actually use -- heading,
// bold, inline code, a table and a fenced block -- plus a tag, so the browser
// proves both that markdown becomes DOM and that HTML in a report does not.
const MD_REPORT = (name, uuid) => [
  '# ' + name,
  '',
  'Rendered report for ' + uuid + ' with **bold** and `inline code`.',
  '',
  '## Summary',
  '| Metric | Count |',
  '| --- | --- |',
  '| Lines | 119 |',
  '',
  '- first bullet',
  '- second bullet',
  '',
  '```',
  'set ip 10.255.255.1 255.255.255.255',
  '```',
  '',
  '<img src=x onerror=alert(1)>'
].join('\n');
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
// `stepDone` is the record's own finished flag, synthesised here for the same
// reason as the two above. On the live box every step that has reached a
// terminal status carries stepDone true -- INCLUDING the ones whose
// queueStatus was left at Running, which is the whole point: in flight is a
// sum over this field and never over the status vocabulary.
const TERMINAL_STATUS = { Complete: 1, Fail: 1, Cancelled: 1, Canceled: 1 };
const doneOf = (s) => !!TERMINAL_STATUS[statusOf(s)];
// A short sentence about the output; the exception cell shows it on hover.
const messageOf = (s) => s.outputStatusMessage ||
  (exceptionOf(s) === 'Exceptions Found' ? 'Exceptions found.' : 'No exceptions found.');

function factCube() {
  const by = new Map();
  memberOf(STEPS).forEach((s) => {
    const grp = relName(s.ztpfRunGroups) || s.ztpfGroup || '';
    const device = relName(s.ztpfDevices);
    if (!device || !grp) return;
    const row = { grp, device, action: actionOf(s), trigger: s.triggerKey || '',
                  status: statusOf(s), exception: exceptionOf(s), done: doneOf(s) };
    const key = [row.grp, row.device, row.action, row.trigger, row.status,
                 row.exception, row.done].join('|');
    const got = by.get(key) || Object.assign({ secs: 0, n: 0 }, row);
    got.n += 1;
    got.secs += Number(s.stepTimeSeconds) || 0;
    by.set(key, got);
  });
  return { 'hydra:member': [...by.values()] };
}
const FACTS = factCube();

const stampOf = (v) => (Number(v) > 0
  ? new Date(Number(v) * 1000).toISOString().replace('T', ' ').replace(/\..*/, '')
  : null);

// One run's steps, as the aggregate the expand fetches.
function stepsForGroup(names) {
  const want = [].concat(names || []);
  const m = memberOf(STEPS)
    .filter((s) => want.indexOf(relName(s.ztpfRunGroups) || s.ztpfGroup) !== -1)
    .map((s) => ({
      // Grouped by uuid on the real box, so each row IS one step.
      uuid: s.uuid, device: relName(s.ztpfDevices), stepNumber: s.stepNumber,
      step: s.name, action: actionOf(s), trigger: s.triggerKey || '',
      status: statusOf(s),
      exception: exceptionOf(s), message: messageOf(s), done: doneOf(s),
      // A `max` over a timestamp column returns a formatted UTC STRING, not
      // the epoch the record carries. Emit what the platform emits.
      startedAt: stampOf(s.stepStartTimestamp),
      finishedAt: stampOf(s.stepStopTimestamp),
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

  // The six filter axes are behind a Filters toggle -- they are the widest
  // thing on the page and most sessions narrow once, so the panel is shut on
  // arrival. Any spec that asserts ON an axis has to open it first.
  // The newest run group in the capture -- the one the runs view opens itself.
  const NEWEST = 'ztpf-1787603831-118';

  // The newest run opens ITSELF on arrival (config.autoExpandGroups), so a
  // spec that just clicks the header closes the thing it wanted to read.
  // Open by intent, not by toggling.
  async function openRun(run) {
    const body = run.getByTestId('rr-run-body');
    if (!(await body.count())) await run.getByTestId('rr-run-head').click();
    await expect(body).toBeVisible();
    return body;
  }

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
          const doc = stepsForGroup(byGroup && byGroup.value);
          // The EXPORT asks for the same step shape plus `grp`, over every run
          // in the window at once; the list query is scoped to one run and has
          // no group column. Stamp it, so the two stay distinguishable here the
          // way they are on the wire.
          if (alias.indexOf('grp') !== -1) {
            const byUuidIdx = {};
            memberOf(STEPS).forEach((x) => {
              byUuidIdx[x.uuid] = relName(x.ztpfRunGroups) || x.ztpfGroup || '';
            });
            doc['hydra:member'].forEach((m) => { m.grp = byUuidIdx[m.uuid] || ''; });
          }
          return r.fulfill(json(doc));
        }
        if (alias.indexOf('exception') !== -1) {
          // __crowdActions: one distinct action name per fact row, so the
          // action axis has far more values than FACET_MIN_TO_HIDE and
          // genuinely collapses. The captured fleet has only five actions.
          if (config && config.__crowdActions) {
            return r.fulfill(json({
              'hydra:member': memberOf(FACTS).map((m, i) => Object.assign({}, m,
                { action: 'FortiManager Automation Action ' + (i + 1) })),
              'hydra:totalItems': memberOf(FACTS).length
            }));
          }
          return r.fulfill(json(FACTS));
        }
        return r.fulfill(json(STEP_AGG));
      }
      // FOUR reads share this URL now. A uuid filter is one step's rendered
      // report, fetched only when a step is expanded; a per-device filter is
      // the lazy phase fetch; anything else is the failures-only slice.
      const byUuid = (body.filters || []).filter((f) => f.field === 'uuid')[0];
      // TWO reads filter on uuid, told apart by the projection exactly as the
      // server would: one step's report (`eq`, outputMarkdown) against the
      // export's chunked outputText pass (`in`). Serving one answer to both
      // would let the export ship an empty output column while every
      // assertion about it still passed.
      if (byUuid && (body.__selectFields || []).indexOf('outputText') !== -1) {
        const want = [].concat(byUuid.value);
        return r.fulfill(json({
          'hydra:member': want.map((u) => ({ uuid: u, outputText: 'output for ' + u })),
          'hydra:totalItems': want.length
        }));
      }
      if (byUuid) {
        const rec = memberOf(STEPS).filter((x) => x.uuid === byUuid.value)[0] || {};
        return r.fulfill(json({ 'hydra:member': [{
          uuid: byUuid.value,
          // outputMarkdown is not in the capture -- it is a whole rendered
          // document per step, which is exactly why it is never fetched with
          // the list. Synthesised here, per-step, so "empty" stays testable.
          outputMarkdown: rec.name === STEP_WITH_NO_REPORT ? ''
            : MD_REPORT(rec.name || 'Step', byUuid.value)
        }], 'hydra:totalItems': 1 }));
      }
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
    // The run group's OWN status picklist. Synthesised rather than written
    // into the capture, for the same reason as the tags: the capture records
    // what one appliance returned, and it predates this projection. Opt-in,
    // so the specs that exercise the FALLBACK (a run the automation has not
    // stamped yet, which is what the raw fixture is) keep doing that.
    const withStatus = (doc, values) => ({
      'hydra:member': memberOf(doc).map((m, i) => Object.assign({}, m,
        { status: { itemValue: values[i % values.length] } })),
      'hydra:totalItems': memberOf(doc).length
    });
    let groupsDoc = (config && config.__noGroups) ? EMPTY
      : (config && config.__tags) ? tagged(GROUPS, [['wave006'], ['wave04']]) : GROUPS;
    if (config && config.__groupStatus) {
      groupsDoc = withStatus(groupsDoc, [].concat(config.__groupStatus));
    }
    const devicesDoc = config && config.__tags
      ? tagged(DEVICES, [['edge'], ['core'], ['edge'], []]) : DEVICES;
    // The automation-action module: read only to turn an action NAME into the
    // uuid its arrow links to. Synthesised from the names the capture's steps
    // actually carry, so the arrows resolve for exactly the rows on screen.
    const ACTION_NAMES = [...new Set(memberOf(STEPS).map(actionOf).filter(Boolean))];
    const ACTION_DOC = {
      'hydra:member': ACTION_NAMES.map((n, i) => ({ name: n, uuid: 'act-uuid-' + i })),
      'hydra:totalItems': ACTION_NAMES.length
    };
    await page.route('**/api/query/ztpf_automation_actions**', (r) =>
      r.fulfill(json((config && config.__noActions) ? EMPTY : ACTION_DOC)));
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
    await mount(page, {});
    await expect(page.getByTestId('ztp-run-report-root')).toBeVisible();
    // ONE summary band now, above the view switch and belonging to neither
    // view -- both layouts are folds of the same filtered cube.
    await expect(page.getByTestId('rr-kpis-runs')).toBeVisible();
    // The run total is the HERO number at the left of the band -- it used to
    // be a line in the prose panel as well, and a figure printed twice in one
    // box teaches that neither copy is the one to read.
    await expect(page.getByTestId('rr-headline-n')).toHaveText('2');
    await expect(page.getByTestId('rr-fact-runs')).toHaveCount(0);
  });

  test('the run-group row limit caps the list, not the headline', async ({ page }) => {
    // Regression: the limit used to slice the runs BEFORE anything was
    // counted, so a wide window summarised only the newest N runs.
    await mount(page, { runGroupLimit: 1 });
    await expect(page.getByTestId('rr-headline-n')).toHaveText('2');
    await expect(page.getByTestId('rr-range-note')).toContainText('2 run groups in this window');
    await expect(page.getByTestId('rr-run')).toHaveCount(1);
    await expect(page.getByTestId('rr-run-count')).toContainText('1 of 2 runs shown');
    await page.getByTestId('rr-runs-show-more').click();
    await expect(page.getByTestId('rr-run')).toHaveCount(2);
    await expect(page.getByTestId('rr-runs-more')).toHaveCount(0);
    await expect(page.getByTestId('rr-headline-n')).toHaveText('2');
  });

  // -------------------------------------------------------------------------
  // TWO views, and only two. These render each one in a real browser, because
  // the whole point is that the other is reachable -- a switcher that flips a
  // scope flag while only one body is ever wired up would pass every unit test
  // and show an empty widget.
  // -------------------------------------------------------------------------
  test('the switcher moves between the two views, and offers only those', async ({ page }) => {
    await mount(page, {});
    await expect(page.getByTestId('rr-layout-body-groups')).toBeVisible();

    // The retired layouts are not merely hidden -- they are not offered.
    await expect(page.getByTestId('rr-layout-answer')).toHaveCount(0);
    await expect(page.getByTestId('rr-layout-console')).toHaveCount(0);

    // Charts sits first: a third reading of the same filtered cube (over
    // time, and by facet), not a fourth thing bolted onto the end of the
    // list. The tabs are icon-only, so the label lives in `title`.
    const buttons = page.locator('[data-testid="rr-layout-switch"] button');
    await expect(buttons).toHaveCount(3);
    await expect(buttons.nth(0)).toHaveAttribute('title', 'Charts');
    await expect(buttons.nth(1)).toHaveAttribute('title', 'Run Groups');
    await expect(buttons.nth(2)).toHaveAttribute('title', 'Devices');

    await page.getByTestId('rr-layout-grid').click();
    await expect(page.getByTestId('rr-layout-body-grid')).toBeVisible();
    await expect(page.getByTestId('rr-layout-body-groups')).toHaveCount(0);

    await page.getByTestId('rr-layout-groups').click();
    await expect(page.getByTestId('rr-layout-body-groups')).toBeVisible();
    await expect(page.getByTestId('rr-layout-body-grid')).toHaveCount(0);
  });

  test('the charts tab lays out pies 3-4-3: who ran, then its status, then how it ran', async ({ page }) => {
    await mount(page, {});
    await page.getByTestId('rr-layout-charts').click();
    await expect(page.getByTestId('rr-layout-body-charts')).toBeVisible();

    const top = page.locator('.rr-charts-top .rr-chart-card');
    const mid = page.locator('.rr-charts-mid .rr-chart-card');
    const bottom = page.locator('.rr-charts-bottom .rr-chart-card');
    // A card only renders when its facet actually has a vocabulary
    // (facetDonuts[f.id]), so this fixture may not populate every one --
    // the ORDER and the ROW a present card lands in is what this pins.
    await expect(top.filter({ hasText: 'Run group' })).toBeVisible();
    await expect(top.filter({ hasText: 'Device' })).toBeVisible();
    await expect(mid.filter({ hasText: 'Step status' })).toBeVisible();
    await expect(mid.filter({ hasText: 'Step exception' })).toBeVisible();
  });

  test('Run Group Status and Device Status are filter axes, beside Run Group', async ({ page }) => {
    await mount(page, {});
    await page.getByTestId('rr-filter-toggle').click();
    const panel = page.getByTestId('rr-facets');
    await expect(panel.getByTestId('rr-facet-groupStatus')).toBeVisible();
    await expect(panel.getByTestId('rr-facet-deviceStatus')).toBeVisible();
  });

  test('a dashboard still pinned to a retired layout renders the runs view', async ({ page }) => {
    // A tile that came back blank after an upgrade reads as data loss.
    await mount(page, { layout: 'console' });
    await expect(page.getByTestId('rr-layout-body-groups')).toBeVisible();
    await expect(page.getByTestId('rr-run').first()).toBeVisible();
  });

  // -------------------------------------------------------------------------
  // THE DEVICE GRID: the same cube pivoted onto devices.
  // -------------------------------------------------------------------------
  test('the device grid lists devices with their status, last run and clock', async ({ page }) => {
    await mount(page, { layout: 'grid' });
    const rows = page.getByTestId('rr-device');
    await expect(rows.first()).toBeVisible();
    const head = rows.first().getByTestId('rr-device-head');
    // The device's own name, its step count, and the run it was last in.
    await expect(head.getByTestId('rr-device-name')).not.toBeEmpty();
    await expect(head.getByTestId('rr-device-stepcount')).not.toBeEmpty();
    await expect(head.getByTestId('rr-device-lastrun')).toContainText('ztpf-');
    // Started and completed are both stated; a finished run must not read as
    // running, and a running one must not invent a completion time.
    await expect(head.getByTestId('rr-device-run-started')).not.toBeEmpty();
    await expect(head.getByTestId('rr-device-run-finished')).not.toBeEmpty();
  });

  test('clicking a device expands it to its steps, led by the RUN GROUP', async ({ page }) => {
    await mount(page, { layout: 'grid' });
    const row = page.getByTestId('rr-device').first();
    await row.getByTestId('rr-device-head').click();
    const table = row.getByTestId('rr-device-steps');
    await expect(table).toBeVisible();
    // The same shape as the run view's table, with the run group standing
    // where the device stands there. The row you opened already names the
    // device; what it cannot tell you, now that the rows span every dispatch
    // this device took part in, is WHICH one each step belongs to.
    const heads = table.locator('thead th');
    await expect(heads).toHaveCount(10);
    await expect(table.locator('thead')).not.toContainText('Device');
    await expect(heads.nth(1)).toHaveText('Run group');
    await expect(heads.nth(2)).toHaveText('Step#');
    await expect(heads.nth(3)).toHaveText('Step name');
    await expect(heads.nth(4)).toHaveText('Automation action');
    await expect(heads.nth(5)).toHaveText('Action type');
    await expect(heads.nth(6)).toHaveText('Status');
    await expect(heads.nth(7)).toHaveText('Output status');
    await expect(heads.nth(8)).toHaveText('Started - stopped');
    const first = row.getByTestId('rr-device-step').first();
    await expect(first).toBeVisible();
    // The cell is a filter, and it carries the arrow to the run's record.
    await expect(first.getByTestId('rr-device-step-group')).not.toHaveText('');
  });

  test('a device row covers EVERY run it appears in, not just its last', async ({ page }) => {
    await mount(page, { layout: 'grid', range: 'all' });
    // Find a device the capture put in more than one dispatch. If the fleet
    // never did that there is nothing here to prove, and saying so beats a
    // test that passes by measuring one run against itself.
    const rows = page.getByTestId('rr-device');
    const n = await rows.count();
    let found = null;
    for (let i = 0; i < n; i++) {
      const row = rows.nth(i);
      await row.getByTestId('rr-device-head').click();
      const groups = row.getByTestId('rr-device-step-group');
      await expect(row.getByTestId('rr-device-steps')).toBeVisible();
      const names = new Set(await groups.allTextContents());
      if (names.size > 1) { found = names; break; }
      await row.getByTestId('rr-device-head').click();
    }
    test.skip(!found, 'no device in the capture ran in more than one run group');
    expect(found.size).toBeGreaterThan(1);
  });

  test('the step number and its arrow are ONE link, in both tables', async ({ page }) => {
    await mount(page);
    const body = await openRun(page.getByTestId('rr-run').first());
    const link = body.getByTestId('rr-step-link').first();
    await expect(link).toBeVisible();
    // The number lives INSIDE the anchor -- not beside it. Two hit areas an
    // ellipsis apart doing the same thing is a control you have to aim at.
    await expect(link.locator('.stepno')).toBeVisible();
    await expect(link.locator('.rr-open')).toBeVisible();
    const tag = await link.evaluate((el) => el.tagName);
    expect(tag).toBe('A');
    await expect(link).toHaveAttribute('title', 'Open Record');
    // ...and the whole thing points at the step record.
    const href = await link.getAttribute('href');
    expect(href).toContain('ztpf_device_automation_steps');
  });

  // -------------------------------------------------------------------------
  // 1.0.21: the trigger axis, the narrative summary, and one expand control.
  // -------------------------------------------------------------------------
  test('Automation action type is a filter axis, and a step column', async ({ page }) => {
    await mount(page, { range: 'all' });
    const panel = await openFilters(page);
    const axis = panel.getByTestId('rr-facet-trigger');
    await expect(axis).toBeVisible();
    // The chips are the values the capture's steps actually carry.
    await expect(axis.locator('button.fc-chip').first()).toBeVisible();
    // The column draws it, and clicking the cell filters by it -- which is
    // what makes a step row readable without going back up to the panel.
    const cell = page.getByTestId('rr-step').first().getByTestId('rr-step-trigger');
    const value = (await cell.innerText()).trim();
    expect(value.length).toBeGreaterThan(0);
    await cell.click();
    await expect(page.getByTestId('rr-filter-toggle')).toContainText('1');
    // Every step still on screen is of that type.
    for (const t of await page.getByTestId('rr-step-trigger').allInnerTexts()) {
      expect(t.trim()).toBe(value);
    }
  });

  test('the summary is prose on the left and buttons on the right', async ({ page }) => {
    await mount(page, { range: 'all' });
    // The narrative carries the totals; it must NOT restate the five numbers
    // that are buttons, or neither panel reads as reliably clickable. Run
    // groups is not among the facts either -- it is the HERO number at the
    // left of the band, and a figure printed twice teaches that neither copy
    // is the one to read.
    const facts = page.getByTestId('rr-summary-facts');
    await expect(facts).toBeVisible();
    const labels = await facts.locator('.f-l').allInnerTexts();
    expect(labels).not.toContain('Run groups');
    expect(labels).toContain('Devices');
    expect(labels).toContain('Steps');
    expect(labels).toContain('Automation Actions');
    expect(labels.join(' ')).not.toMatch(/failed|Exception/i);
    // ZEROES ARE OMITTED. Nothing in the panel may read as a bare 0.
    for (const n of await facts.locator('.f-n').allInnerTexts()) {
      expect(n.trim()).not.toBe('0');
    }
    // And the three tiles are still there, still clickable.
    await expect(page.getByTestId('kpi-progress')).toBeVisible();
    await expect(page.getByTestId('kpi-steps-failed')).toBeVisible();
    await expect(page.getByTestId('kpi-exceptions')).toBeVisible();
  });

  test('a step row says WHEN it ran, in one cell', async ({ page }) => {
    await mount(page, {});
    const when = page.getByTestId('rr-step').first().locator('.c-when');
    // DD/MM HH:MM:SS - HH:MM:SS, the date spelled once for a same-day step.
    await expect(when).toHaveText(/^\d\d\/\d\d \d\d:\d\d:\d\d - /);
  });

  test('ONE expand/collapse control, below the filters and above the rows', async ({ page }) => {
    await mount(page, {});
    const btn = page.getByTestId('rr-expand-all');
    await expect(btn).toHaveText(/Expand\/Collapse/);
    // The retired per-view buttons are gone, not merely hidden.
    await expect(page.getByTestId('rr-expand-all-runs')).toHaveCount(0);
    await expect(page.getByTestId('rr-expand-all-devices')).toHaveCount(0);
    // It sits after the filter panel in the document, which is what "always
    // below the filters" means when the panel opens and closes above it.
    await openFilters(page);
    const order = await page.evaluate(() => {
      const f = document.querySelector('[data-testid="rr-facets"]');
      const b = document.querySelector('[data-testid="rr-expand-all"]');
      return f.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? 'after' : 'before';
    });
    expect(order).toBe('after');

    // State-driven, because the OPENING state is not fixed: autoExpand opens
    // the newest run AND every failed one, and both fixture runs carry a
    // failure -- so this page arrives fully expanded. The control is a toggle,
    // and what is under test is that it flips and flips back, not which
    // direction it happens to start in.
    const runs = await page.getByTestId('rr-run').count();
    const bodies = page.getByTestId('rr-run-body');
    const openAtFirst = await bodies.count() < runs;
    await btn.click();
    await expect(bodies).toHaveCount(openAtFirst ? runs : 0);
    await btn.click();
    await expect(bodies).toHaveCount(openAtFirst ? 0 : runs);
  });

  test('the view switch sits with the title, not in the button cluster', async ({ page }) => {
    await mount(page, {});
    const inActions = page.locator('.rr-actions [data-testid="rr-layout-switch"]');
    await expect(inActions).toHaveCount(0);
    await expect(page.getByTestId('rr-layout-switch')).toBeVisible();
  });

  test('an action list the box will not serve costs the arrows, not the page', async ({ page }) => {
    await mount(page, { __noActions: true });
    await expect(page.getByTestId('rr-step').first()).toBeVisible();
    await expect(page.getByTestId('rr-error')).toHaveCount(0);
    // No id, no arrow -- an href that 404s reads as a broken widget.
    await expect(page.getByTestId('rr-step-action-link')).toHaveCount(0);
  });

  test('the export menu is opaque, in the HOST theme and not the browser\'s', async ({ page }) => {
    // It shipped as `background: Canvas`, which is the BROWSER's page colour
    // for the OS colour scheme -- so FortiSOAR's dark steel theme under a
    // light OS drew a white menu over a dark dashboard. Paint a dark host and
    // measure what the menu actually comes out as.
    await mount(page, {});
    await page.evaluate(() => {
      const root = document.querySelector('.ztp-rr');
      root.parentNode.style.backgroundColor = 'rgb(24, 30, 38)';
    });
    // Re-measure the way a repaint would.
    await page.evaluate(() => window.__rrAdopt && window.__rrAdopt());
    await page.getByTestId('rr-export').click();
    const pop = page.getByTestId('rr-export-menu');
    await expect(pop).toBeVisible();
    // The property actually landed, and it landed on the HOST's colour --
    // asserting only "not white" would be satisfied by the CSS fallback scrim
    // even if the measurement never ran, which is a test that cannot fail for
    // the reason it exists.
    const popVar = await page.evaluate(() =>
      document.querySelector('.ztp-rr').style.getPropertyValue('--rr-pop').trim());
    expect(popVar).toBe('rgb(24, 30, 38)');
    // ...and the menu is painted with it, fully opaque. A dropdown you can
    // read the table through is not a dropdown.
    const bg = await pop.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).toBe('rgb(24, 30, 38)');
  });

  test('the device grid carries the SAME filter panel as the runs view', async ({ page }) => {
    await mount(page, { layout: 'grid' });
    // Not a different set of chips, and not no chips at all.
    await expect(page.getByTestId('rr-filter-toggle')).toBeVisible();
    const panel = await openFilters(page);
    await expect(panel.getByTestId('rr-facet-device')).toBeVisible();
    await expect(panel.getByTestId('rr-facet-action')).toBeVisible();
    await expect(panel.getByTestId('rr-facet-status')).toBeVisible();
  });

  test('one filter narrows both views, because there is one cube', async ({ page }) => {
    await mount(page, { layout: 'grid' });
    const before = await page.getByTestId('rr-device').count();
    expect(before).toBeGreaterThan(1);
    const panel = await openFilters(page);
    await panel.getByTestId('rr-facet-device').locator('button.fc-chip').first().click();
    await expect(page.getByTestId('rr-device')).toHaveCount(1);
    // ...and the run view, off the same pass, agrees.
    await page.getByTestId('rr-layout-groups').click();
    await expect(page.getByTestId('rr-run').first()).toBeVisible();
    await expect(page.getByTestId('rr-filter-toggle')).toContainText('1');
  });

  // -------------------------------------------------------------------------
  // The summary tiles are filter controls.
  // -------------------------------------------------------------------------
  test('clicking Steps failed selects the chip that produces that number', async ({ page }) => {
    await mount(page, {});
    await page.getByTestId('kpi-steps-failed').click();
    // The panel opens: a filter nobody can see is the state this widget
    // refuses to create.
    await expect(page.getByTestId('rr-facets')).toBeVisible();
    const chip = page.getByTestId('rr-facet-status').locator('button.fc-chip', { hasText: 'Fail' });
    await expect(chip.first()).toHaveClass(/\bon\b/);
    await expect(page.getByTestId('rr-filter-toggle')).toContainText('1');
  });

  test('Steps complete and Exceptions each select their own axis', async ({ page }) => {
    await mount(page, {});
    await page.getByTestId('kpi-progress').click();
    await expect(page.getByTestId('rr-facet-status')
      .locator('button.fc-chip', { hasText: 'Complete' }).first()).toHaveClass(/\bon\b/);
    await page.getByTestId('kpi-exceptions').click();
    await expect(page.getByTestId('rr-facet-exception')
      .locator('button.fc-chip', { hasText: 'Exceptions Found' }).first()).toHaveClass(/\bon\b/);
  });

  test('clicking the same tile twice clears it rather than trapping the view', async ({ page }) => {
    await mount(page, {});
    await page.getByTestId('kpi-steps-failed').click();
    await expect(page.getByTestId('rr-filter-toggle')).toContainText('1');
    await page.getByTestId('kpi-steps-failed').click();
    await expect(page.getByTestId('rr-filter-toggle')).not.toContainText('1');
  });

  // -------------------------------------------------------------------------
  // The run group's own status, and the step's own done flag.
  // -------------------------------------------------------------------------
  test('ztpfRunning wins over the status stamp, live -- status wins once ztpfRunning clears', async ({ page }) => {
    // The fixture's newest run (index 0) carries ztpfRunning true; the other
    // (index 1) does not. ztpfRunning is the automation's own live flag, so a
    // run still flagged running reads "In progress" even once its status
    // picklist has been stamped Complete -- the platform can stamp status
    // slightly ahead of clearing the flag. Once ztpfRunning is false, the
    // group's own status is the authority.
    await mount(page, { __groupStatus: 'Complete' });
    const verdicts = page.getByTestId('rr-run-verdict');
    await expect(verdicts.nth(0)).toHaveText('In progress');
    await expect(verdicts.nth(1)).toHaveText('Complete');
  });

  test('a run stamped Fail is a failure however its steps look, once ztpfRunning is clear', async ({ page }) => {
    await mount(page, { __groupStatus: 'Fail' });
    await expect(page.getByTestId('rr-run-verdict').nth(1)).toHaveText('Failed');
  });

  test('steps in flight counts the done flag, not the status vocabulary', async ({ page }) => {
    // The capture holds 30 steps: 21 at a terminal status (so stepDone) and 9
    // genuinely unfinished -- 8 Queued and 1 Running. In flight must be those
    // 9. It must NOT be 1, which is what reading queueStatus === 'Running'
    // gives, and it must not be 0 either: this number is a sum over the done
    // flag, not a guess from any status.
    await mount(page, { __groupStatus: 'Complete' });
    await expect(page.getByTestId('rr-fact-inFlight').locator('.f-n')).toHaveText('9');
    // ...and the non-running run is still Complete, because that is the
    // group's own status once ztpfRunning is clear -- the two readings are
    // independent on purpose.
    await expect(page.getByTestId('rr-run-verdict').nth(1)).toHaveText('Complete');
  });

  test('the summary counts run groups done and running separately', async ({ page }) => {
    await mount(page, {});
    // One fixture run has reported all 6 declared steps, the other 5 of 6.
    await expect(page.getByTestId('rr-fact-runsDone').locator('.f-n')).toHaveText('1');
    await expect(page.getByTestId('rr-fact-runsRunning').locator('.f-n')).toHaveText('1');
  });

  // -------------------------------------------------------------------------
  // A step opens to the report it produced.
  // -------------------------------------------------------------------------
  test('a step expands to its output markdown, fetched only on demand', async ({ page }) => {
    const stepReads = [];
    await mount(page, {});
    page.on('request', (req) => {
      if (!/ztpf_device_automation_steps/.test(req.url())) return;
      let b = {};
      try { b = JSON.parse(req.postData() || '{}'); } catch (e) { /* ignore */ }
      if ((b.filters || []).some((f) => f.field === 'uuid')) stepReads.push(b);
    });
    const run = page.getByTestId('rr-run').first();
    await openRun(run);
    const step = run.getByTestId('rr-step').first();
    await expect(step).toBeVisible();
    // Nothing fetched yet: the report is not carried with the list.
    expect(stepReads).toHaveLength(0);

    await step.getByTestId('rr-step-toggle').click();
    await expect(run.getByTestId('rr-step-doc').first()).toBeVisible();
    await expect(run.getByTestId('rr-step-doc').first()).toContainText('Rendered report');
    expect(stepReads).toHaveLength(1);
    expect(stepReads[0].__selectFields).toContain('outputMarkdown');
  });

  test('the report renders as markdown, not as its source', async ({ page }) => {
    await mount(page, {});
    const run = page.getByTestId('rr-run').first();
    await openRun(run);
    const step = run.getByTestId('rr-step').first();
    await step.getByTestId('rr-step-toggle').click();
    const doc = run.getByTestId('rr-step-doc').first();
    await expect(doc).toBeVisible();
    const body = doc.getByTestId('rr-step-doc-html');
    // Real DOM, not a wall of # and **.
    await expect(body.locator('h4')).toBeVisible();
    await expect(body.locator('strong')).toHaveText('bold');
    await expect(body.locator('code.md-code-inline').first()).toHaveText('inline code');
    await expect(body.locator('table.md-table th').first()).toHaveText('Metric');
    await expect(body.locator('table.md-table td').nth(1)).toHaveText('119');
    await expect(body.locator('ul.md-list li')).toHaveCount(2);
    await expect(body.locator('pre.md-code')).toContainText('set ip 10.255.255.1');
    await expect(doc).not.toContainText('**bold**');
  });

  test('HTML inside a report is shown as text, never added to the page', async ({ page }) => {
    // The report is written by whatever automation the run carried and is
    // painted into the dashboard's own DOM. This is the guarantee.
    const dialogs = [];
    page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss(); });
    await mount(page, {});
    const run = page.getByTestId('rr-run').first();
    await openRun(run);
    const step = run.getByTestId('rr-step').first();
    await step.getByTestId('rr-step-toggle').click();
    const body = run.getByTestId('rr-step-doc-html');
    await expect(body).toBeVisible();
    // The img never became an element...
    await expect(body.locator('img')).toHaveCount(0);
    // ...and its source is on screen as text.
    await expect(body).toContainText('<img src=x onerror=alert(1)>');
    expect(dialogs).toEqual([]);
  });

  test('Source shows the raw markdown, and back again', async ({ page }) => {
    // A renderer that silently drops a construct it does not handle is
    // otherwise indistinguishable from a report that never contained it.
    await mount(page, {});
    const run = page.getByTestId('rr-run').first();
    await openRun(run);
    const step = run.getByTestId('rr-step').first();
    await step.getByTestId('rr-step-toggle').click();
    const doc = run.getByTestId('rr-step-doc').first();
    await doc.getByTestId('rr-step-doc-raw').click();
    await expect(doc.getByTestId('rr-step-doc-source')).toContainText('**bold**');
    await expect(doc.getByTestId('rr-step-doc-html')).toHaveCount(0);
    await doc.getByTestId('rr-step-doc-raw').click();
    await expect(doc.getByTestId('rr-step-doc-html')).toBeVisible();
  });

  test('a step that produced no report says so instead of spinning', async ({ page }) => {
    await mount(page, {});
    const run = page.getByTestId('rr-run').first();
    await openRun(run);
    const step = run.getByTestId('rr-step')
      .filter({ hasText: STEP_WITH_NO_REPORT }).first();
    await step.getByTestId('rr-step-toggle').click();
    await expect(run.getByTestId('rr-step-doc-empty').first()).toBeVisible();
  });

  test('the exception cell carries the output status message on hover', async ({ page }) => {
    await mount(page, {});
    const run = page.getByTestId('rr-run').first();
    await openRun(run);
    const cell = run.getByTestId('rr-step-exception').first();
    await expect(cell).toHaveAttribute('title', /exceptions/i);
  });

  // -------------------------------------------------------------------------
  // 1.0.23: a headline worth reading, and a filter panel that stays one line.
  // -------------------------------------------------------------------------

  test('the headline carries a narrative paragraph about the window', async ({ page }) => {
    await mount(page, { range: 'all' });
    const narr = page.getByTestId('rr-narrative');
    await expect(narr).toBeVisible();
    const text = (await narr.textContent()).trim();
    // Prose, not a stat line: a sentence, ending in a full stop.
    expect(text.length).toBeGreaterThan(30);
    expect(text).toMatch(/\.$/);
    // It is computed in the controller and only READ here. An unresolved
    // expression is the tell that someone moved it into the template, where
    // a function that picks at random would never let the digest settle.
    expect(text).not.toContain('{{');
    expect(text).not.toMatch(/undefined|NaN/);
  });

  test('the narrative is not the same sentence on every load', async ({ page }) => {
    // A line that reads identically every time stops being read at all --
    // which is the entire reason it replaced a fixed summary string.
    const seen = new Set();
    for (let i = 0; i < 6; i++) {
      await mount(page, { range: 'all' });
      seen.add(((await page.getByTestId('rr-narrative').textContent()) || '').trim());
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  test('the filter axes stack in the order an operator narrows', async ({ page }) => {
    await mount(page, { range: 'all' });
    const panel = await openFilters(page);
    const labels = await panel.locator('.rr-facet .fc-label').allTextContents();
    const want = ['Tag', 'Run group', 'Step status', 'Step exception',
                  'Automation action type', 'Automation action', 'Device'];
    // An axis with no values in this window stays away entirely, so the
    // assertion is about ORDER, not about presence.
    const got = labels.map((t) => t.trim()).filter((t) => want.indexOf(t) !== -1);
    expect(got).toEqual(want.filter((w) => got.indexOf(w) !== -1));
    expect(got.length).toBeGreaterThan(2);
  });

  test('a short axis wraps instead of clipping chips it never offers "+N more" for', async ({ page }) => {
    // An axis at or below FACET_MIN_TO_HIDE never collapses, so it must never
    // take the shut row's nowrap+overflow:hidden either -- in a narrow tile
    // that clipped automation actions off the edge with no way to reach them.
    await page.setViewportSize({ width: 600, height: 900 });
    await mount(page, { range: 'all' });
    const panel = await openFilters(page);
    const action = panel.getByTestId('rr-facet-action');
    await expect(action).not.toHaveClass(/fc-shut/);
    const m = await action.locator('.fc-chips').evaluate((el) =>
      ({ sw: el.scrollWidth, cw: el.clientWidth }));
    expect(m.sw).toBeLessThanOrEqual(m.cw + 1);
  });

  test('a shut axis draws ONE line, with room for its own button', async ({ page }) => {
    // This is the test that cannot be written anywhere but a browser: it is
    // about layout, and jsdom lays nothing out. FACET_PEEK alone could not
    // deliver one line -- eight chips is two rows of run-group names and half
    // a row of statuses, and which one you get depends on the vocabulary, the
    // font the theme picked and how wide the tile was dragged.
    // A NARROW tile, deliberately. At the default width eight chips happen to
    // fit, so a test taken at that size passes with the measurement ripped
    // out -- it proves the constant was lucky, not that the row is bounded.
    // A dashboard tile is routinely this narrow.
    await page.setViewportSize({ width: 600, height: 900 });
    await mount(page, { range: 'all', __crowdActions: true });
    const panel = await openFilters(page);
    const rows = panel.locator('.rr-facet.fc-shut');
    const n = await rows.count();
    expect(n).toBeGreaterThan(0);
    // The fit pass runs on a $timeout AFTER the panel opens (it has no width
    // to measure while shut), so "visible" is not yet "fitted". Wait for the
    // measured state -- no shut row overflowing -- before asserting on it.
    await expect.poll(() => rows.evaluateAll((els) => els.every((el) => {
      const b = el.querySelector('.fc-chips');
      return b && b.scrollWidth <= b.clientWidth + 1;
    })), { timeout: 3000 }).toBe(true);
    for (let i = 0; i < n; i++) {
      const box = rows.nth(i).locator('.fc-chips');
      // "One line" is a statement about the row's HEIGHT, not about its
      // children's top edges: the chips and the "+N more" are different
      // heights and the row centres them, so they legitimately start at
      // different offsets while sitting side by side.
      const m = await box.evaluate((el) => {
        const kids = Array.from(el.children).filter((c) => c.offsetParent !== null);
        return {
          kids: kids.length,
          height: el.clientHeight,
          tallest: Math.max.apply(null, kids.map((c) => c.offsetHeight)),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth
        };
      });
      expect(m.kids).toBeGreaterThan(0);
      // One row tall: a second line of chips would roughly double this.
      expect(m.height).toBeLessThanOrEqual(m.tallest + 2);
      // ...and it fits WITHOUT the nowrap simply clipping chips out of sight,
      // which is the failure mode the measurement exists to prevent. A row
      // that hides a chip it never counted is worse than one that wraps.
      expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth + 1);
    }
  });

  test('"+N more" and "Show fewer" are never on screen together', async ({ page }) => {
    // The bug: "+N more" was drawn whenever the axis had hidden values, which
    // is STILL TRUE once you open it. So the button that opened the row sat
    // beside the "Show fewer" that closes it, and clicking it again read as a
    // control that does nothing.
    await mount(page, { range: 'all' });
    const panel = await openFilters(page);
    const axes = ['group', 'device', 'action', 'trigger', 'status', 'exception', 'tag'];
    let exercised = 0;
    for (const id of axes) {
      const more = panel.getByTestId('rr-facet-' + id + '-more');
      if (!(await more.count()) || !(await more.isVisible())) continue;
      exercised++;
      await more.click();
      // The one that opened it is gone, and the one that closes it is there.
      await expect(panel.getByTestId('rr-facet-' + id + '-less')).toBeVisible();
      await expect(more).toHaveCount(0);
      // ...and it goes back.
      await panel.getByTestId('rr-facet-' + id + '-less').click();
      await expect(panel.getByTestId('rr-facet-' + id + '-more')).toBeVisible();
      await expect(panel.getByTestId('rr-facet-' + id + '-less')).toHaveCount(0);
    }
    test.skip(!exercised, 'no axis in the capture has more values than fit on a line');
    expect(exercised).toBeGreaterThan(0);
  });

  test('the count on "+N more" matches what was actually drawn', async ({ page }) => {
    // "+17 more" beside three chips and twenty values is the arithmetic bug
    // the measurement introduces if the button is left reading FACET_PEEK.
    await mount(page, { range: 'all' });
    const panel = await openFilters(page);
    const axes = ['group', 'device', 'action', 'trigger', 'status', 'exception', 'tag'];
    let exercised = 0;
    for (const id of axes) {
      const axis = panel.getByTestId('rr-facet-' + id);
      const more = panel.getByTestId('rr-facet-' + id + '-more');
      if (!(await more.count()) || !(await more.isVisible())) continue;
      exercised++;
      const shown = await axis.locator('button.fc-chip').count();
      const hidden = Number(((await more.textContent()) || '').match(/\d+/)[0]);
      await more.click();
      const all = await axis.locator('button.fc-chip').count();
      expect(shown + hidden).toBe(all);
      await panel.getByTestId('rr-facet-' + id + '-less').click();
    }
    test.skip(!exercised, 'no axis in the capture collapses');
  });

  test('an axis with something selected always draws in full', async ({ page }) => {
    // The fit measurement must never create the unseeable state the panel has
    // refused since 1.0.16: an active chip the user cannot see or undo.
    await mount(page, { range: 'all' });
    const panel = await openFilters(page);
    const axis = panel.getByTestId('rr-facet-status');
    await axis.locator('button.fc-chip').first().click();
    await expect(axis).not.toHaveClass(/fc-shut/);
    await expect(panel.getByTestId('rr-facet-status-more')).toHaveCount(0);
  });

    test('the time scale offers the windows an operator actually asks for', async ({ page }) => {
    await mount(page, {});
    for (const id of ['24h', '48h', '72h', '5d', '7d', '15d', '30d', '60d', '90d', 'all']) {
      await expect(page.getByTestId('rr-range-' + id)).toBeVisible();
    }
  });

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
    // This run is still flagged ztpfRunning, so its verdict reads "In
    // progress" -- the live flag wins over any step-derived reading -- while
    // the step-level facts underneath it still surface the failure and the
    // exception on their own counters.
    await expect(first.getByTestId('rr-run-verdict').first()).toContainText('In progress');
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

  test('the run row deep-links from an arrow beside its NAME', async ({ page }) => {
    await mount(page);
    const link = page.getByTestId('rr-run').first().getByTestId('rr-run-link');
    await expect(link).toHaveAttribute('href',
      '/modules/view-panel/ztpf_run_groups/rg-uuid-1');
    await expect(link).toHaveAttribute('title', 'Open Record');
    // It sits inside the run-id span, next to the name -- not pinned to the
    // far right of the row, a screen away from what it opens.
    const inName = page.getByTestId('rr-run').first()
      .locator('.run-id [data-testid="rr-run-link"]');
    await expect(inName).toHaveCount(1);
  });

  test('every level of a step row has its own Open Record arrow', async ({ page }) => {
    await mount(page);
    const st = page.getByTestId('rr-step').first();
    await expect(st.getByTestId('rr-step-link')).toHaveAttribute(
      'href', /\/modules\/view-panel\/ztpf_device_automation_steps\//);
    await expect(st.getByTestId('rr-step-device-link')).toHaveAttribute(
      'href', /\/modules\/view-panel\/ztpf_devices\//);
    await expect(st.getByTestId('rr-step-action-link')).toHaveAttribute(
      'href', /\/modules\/view-panel\/ztpf_automation_actions\//);
    for (const id of ['rr-step-link', 'rr-step-device-link', 'rr-step-action-link']) {
      await expect(st.getByTestId(id)).toHaveAttribute('title', 'Open Record');
    }
  });

  test('step name and automation action get similar width; action arrow stays on its line', async ({ page }) => {
    await page.setViewportSize({ width: 1870, height: 900 });
    await mount(page);
    const st = page.getByTestId('rr-step').first();
    const m = await st.evaluate((tr) => {
      const w = (sel) => tr.querySelector(sel).getBoundingClientRect();
      const btn = tr.querySelector('[data-testid="rr-step-action"]').getBoundingClientRect();
      const arrow = tr.querySelector('[data-testid="rr-step-action-link"]').getBoundingClientRect();
      return { step: w('.c-step').width, act: w('.c-act').width,
               sameLine: Math.abs(btn.top - arrow.top) < btn.height };
    });
    expect(Math.abs(m.step - m.act)).toBeLessThanOrEqual(2);
    expect(m.sameLine).toBe(true);
    await expect(st.locator('.c-step')).toHaveAttribute('title', /.+/);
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

  test('neither view repeats a run-group table under itself', async ({ page }) => {
    // The tail table was a second listing of the run groups, shown under the
    // flat layouts. Both of those are gone, and so is it -- the run view IS
    // the run-group listing, and the same table twice on one page reads as a
    // rendering bug.
    await mount(page);
    await expect(page.getByTestId('rr-group-table')).toHaveCount(0);
    await page.getByTestId('rr-layout-grid').click();
    await expect(page.getByTestId('rr-group-table')).toHaveCount(0);
  });

  async function downloadText(page, testid) {
    const dl = page.waitForEvent('download');
    await page.getByTestId(testid).click();
    const stream = await (await dl).createReadStream();
    let text = '';
    for await (const chunk of stream) text += chunk;
    return text;
  }

  /** The four sibling CSV buttons are ONE menu now, so every export test has
   *  to open it first. That is the behaviour, not a detour: a menu entry that
   *  cannot be reached is the same defect as a button wired to nothing. */
  async function exportVia(page, testid) {
    await page.getByTestId('rr-export').click();
    await expect(page.getByTestId('rr-export-menu')).toBeVisible();
    return downloadText(page, testid);
  }

  test('Export: Devices is one row per device, as filtered', async ({ page }) => {
    await mount(page, { layout: 'grid' });
    const text = await exportVia(page, 'rr-export-devices');
    const lines = text.trim().split('\r\n');
    expect(lines[0]).toMatch(/^Device,Management IP,Platform,Firmware,Device status/);
    expect(text).toContain('fgt-branch-02');
    expect(text).toContain(NEWEST);
  });

  test('Export: Run Groups summarises the dispatches on screen', async ({ page }) => {
    await mount(page);
    const text = await exportVia(page, 'rr-export-rungroups');
    expect(text.trim().split('\r\n')[0])
      .toMatch(/^Run group,Status,Verdict,Created,Completed,Devices/);
    expect(text).toContain(NEWEST);
  });

  test('Export: Steps reads EVERY run in the window, and its output text', async ({ page }) => {
    // The point of the step sheet: only expanded runs have their steps
    // fetched, so an export of what is on screen would hand back the one run
    // that opened itself. It re-reads the window, then reads outputText in a
    // second pass.
    await mount(page);
    const text = await exportVia(page, 'rr-export-steps');
    const head = text.trim().split('\r\n')[0];
    expect(head).toMatch(/^Run group,Device,Step #,Step name,Automation action,Action type/);
    expect(head).toContain('Output text');
    // Both runs, not just the auto-expanded one.
    expect(text).toContain(NEWEST);
    const groups = new Set(text.trim().split('\r\n').slice(1)
      .map((l) => l.split(',')[0]).filter(Boolean));
    expect(groups.size).toBeGreaterThan(1);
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

  test('no per-device phase query is issued, in either view', async ({ page }) => {
    // The phase prefetch is retired. It warmed a per-DEVICE step list, which
    // only the flat layouts ever had: the run view expands straight to its
    // steps and the device view reuses those same rows. Leaving it running
    // would be a handful of queries per load for a list nothing can click.
    const phaseReqs = [];
    page.on('request', (req) => {
      if (req.method() !== 'POST') return;
      if (!/ztpf_device_automation_steps/.test(req.url())) return;
      let b = {};
      try { b = JSON.parse(req.postData() || '{}'); } catch (e) { /* ignore */ }
      if ((b.filters || []).some((f) => f.field === 'ztpfDevices.name')) phaseReqs.push(b);
    });
    await mount(page, { prefetchDevices: 9 });
    await expect(page.getByTestId('rr-run').first()).toBeVisible();
    expect(phaseReqs).toHaveLength(0);

    await page.getByTestId('rr-layout-grid').click();
    await page.getByTestId('rr-device').first().getByTestId('rr-device-head').click();
    await expect(page.getByTestId('rr-device-steps').first()).toBeVisible();
    // Even the drill-down goes through the per-RUN aggregate, not a per-device
    // record read.
    expect(phaseReqs).toHaveLength(0);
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
    await openFilters(page);
    await expect(page.getByTestId('rr-facet-tag')).toHaveCount(0);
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
    await expect(page.getByTestId('rr-fact-steps').locator('.f-n')).toHaveText('30');
    await page.getByTestId('rr-facet-status')
      .getByRole('button', { name: /^Fail/ }).first().click();
    // The summary above the list describes the list, ALWAYS -- a tile that
    // keeps describing the fetch while the list describes the filter is the
    // defect this widget already shipped once, at the device level: a "0
    // failed" tile directly above a chip that had narrowed the list to a run
    // with two failures. Both runs here contain a failure, so the run COUNT
    // is unchanged; every step number above it is not.
    await expect(page.getByTestId('rr-fact-steps').locator('.f-n')).toHaveText('2');
    await expect(page.getByTestId('kpi-steps-failed')).toContainText('2');
    // Zero steps complete in this narrowed view -- the percent is HIDDEN, not
    // printed as "0%", since a percent beside a zero count answers a question
    // nobody asked.
    await expect(page.getByTestId('kpi-progress').locator('.n')).toHaveText('0');
    await expect(page.getByTestId('kpi-progress').locator('.p')).toHaveCount(0);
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

  // -------------------------------------------------------------------------
  // RUN AUTOMATION. Pick devices, hand them to a Manual playbook -- which then
  // asks for the automation profile through its own prompt.
  // -------------------------------------------------------------------------
  async function routeAutomation(page) {
    const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const seen = { deviceQuery: null, triggers: [] };
    const OK = [
      { '@id': '/api/3/ztpf_devices/u-a', uuid: 'u-a', name: 'FGT-EDGE-1', managementIP: '198.51.100.11', platform: 'FortiGate-VM64', firmware: '7.6.7' },
      { '@id': '/api/3/ztpf_devices/u-b', uuid: 'u-b', name: 'FGT-EDGE-2', managementIP: '198.51.100.12', platform: 'FortiGate-VM64', firmware: '7.6.7' },
      { '@id': '/api/3/ztpf_devices/u-c', uuid: 'u-c', name: 'FGT-CORE-1', managementIP: '198.51.100.21', platform: 'FortiGate-200F', firmware: '7.4.9' }
    ];
    // Registered AFTER mount, so it wins for the automation read; every other
    // device read falls through to the fleet fixture.
    await page.route('**/api/query/ztpf_devices**', (r) => {
      const b = r.request().postDataJSON() || {};
      if (!(b.filters || []).some((f) => f.field === 'ztpfRunning')) return r.fallback();
      seen.deviceQuery = b;
      return r.fulfill(json({ 'hydra:member': OK, 'hydra:totalItems': OK.length }));
    });
    await page.route('**/api/query/workflows**', (r) => r.fulfill(json({
      'hydra:member': [{ uuid: 'pb-uuid', name: 'Add Steps to Device from Profile' }] })));
    await page.route('**/api/3/workflows/pb-uuid**', (r) => r.fulfill(json({
      triggerStep: '/api/3/workflow_steps/t1',
      steps: [{ uuid: 't1', arguments: { route: 'route-xyz' } }] })));
    await page.route('**/api/triggers/1/action/**', (r) => {
      seen.triggers.push({ url: r.request().url(), body: r.request().postDataJSON() });
      return r.fulfill(json({ task_id: 'task-1' }));
    });
    return seen;
  }

  test('Run Automation lists Ok devices and starts the playbook on the picked ones', async ({ page }) => {
    // Wide, like a full-width dashboard tile: bare `fr` columns spread one
    // row across the whole width at this size.
    await page.setViewportSize({ width: 2200, height: 900 });
    await mount(page, {});
    const seen = await routeAutomation(page);
    await page.getByTestId('rr-run-automation').click();
    const panel = page.getByTestId('rr-auto-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('rr-auto-device')).toHaveCount(3);
    expect(seen.deviceQuery.filters).toEqual([
      { field: 'status.itemValue', operator: 'eq', value: 'Ok' },
      { field: 'ztpfRunning', operator: 'neq', value: true }
    ]);

    // The checkbox is a square control, not stretched to its grid track, and
    // the columns sit beside the name rather than spread across the tile.
    const geo = await panel.getByTestId('rr-auto-device').first().evaluate((row) => {
      const cb = row.querySelector('input[type=checkbox]').getBoundingClientRect();
      const r = row.getBoundingClientRect();
      const ip = row.children[2].getBoundingClientRect();
      return { w: cb.width, h: cb.height, ipOffset: ip.left - r.left };
    });
    expect(geo.w).toBe(geo.h);
    expect(geo.w).toBeLessThanOrEqual(16);
    expect(geo.ipOffset).toBeLessThanOrEqual(320);

    // Nothing picked, nothing to run.
    await expect(page.getByTestId('rr-auto-run')).toBeDisabled();

    // Search narrows, and All ticks only what the search shows.
    await page.getByTestId('rr-auto-search').fill('edge');
    await expect(panel.getByTestId('rr-auto-device')).toHaveCount(2);
    await page.getByTestId('rr-auto-all').click();
    await expect(page.getByTestId('rr-auto-count')).toHaveText('2 of 3 selected');
    await expect(page.getByTestId('rr-auto-run')).toHaveText('Run on 2');

    await page.getByTestId('rr-auto-run').click();
    await expect(page.getByTestId('rr-auto-done')).toContainText('on 2 devices');
    await expect(page.getByTestId('rr-auto-done')).toContainText('ask for the automation profile');
    expect(seen.triggers).toHaveLength(1);
    expect(seen.triggers[0].url).toMatch(/\/api\/triggers\/1\/action\/route-xyz$/);
    expect(seen.triggers[0].body).toEqual({
      __resource: 'ztpf_devices', __uuid: 'pb-uuid',
      records: ['/api/3/ztpf_devices/u-a', '/api/3/ztpf_devices/u-b']
    });

    // A successful dispatch minimizes the picker -- the device list, search
    // and All/None controls are gone, and the run list underneath (where the
    // new run is about to show up) is what's on screen. The confirmation and
    // its own Close/Run more controls are what's left.
    await expect(panel.getByTestId('rr-auto-device')).toHaveCount(0);
    await expect(page.getByTestId('rr-auto-search')).toHaveCount(0);
    await page.getByTestId('rr-auto-cancel-min').click();
    await expect(panel).toHaveCount(0);
  });

  test('minimized Run Automation reopens full-size for another batch', async ({ page }) => {
    await page.setViewportSize({ width: 2200, height: 900 });
    await mount(page, {});
    await routeAutomation(page);
    await page.getByTestId('rr-run-automation').click();
    await page.getByTestId('rr-auto-all').click();
    await page.getByTestId('rr-auto-run').click();
    await expect(page.getByTestId('rr-auto-done')).toBeVisible();
    await expect(page.getByTestId('rr-auto-device')).toHaveCount(0);

    await page.getByTestId('rr-auto-expand').click();
    await expect(page.getByTestId('rr-auto-device')).toHaveCount(3);
  });

  test('Run Automation can be turned off in the config', async ({ page }) => {
    await mount(page, { showRunAutomation: false });
    await expect(page.getByTestId('rr-refresh')).toBeVisible();
    await expect(page.getByTestId('rr-run-automation')).toHaveCount(0);
  });
});
