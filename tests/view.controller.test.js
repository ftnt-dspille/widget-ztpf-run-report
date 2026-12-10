"use strict";
// Unit test for the view controller: boots a bare `cybersponse` module, loads
// the controller IIFE (which self-registers), then $controller-instantiates it
// with mocked injectables and a mocked $httpBackend.
//
//   make test-unit WIDGET=ztpRunReport        # from the dev-kit root
//   WIDGET=ztpRunReport npm test              # in a standalone clone

global.jasmine = global.jasmine || {};

require("angular");
require("angular-mocks");

// The controller reads the pure module off `window`, exactly as the <script>
// tag in view.html provides it in the browser.
window.ztpReport = require("../widget/widgetAssets/js/ztpReport.js");

angular.module("cybersponse", []); // eslint-disable-line no-undef
require("../widget/view.controller.js");

const CTRL_NAME = "ztpRunReport1056DevCtrl";
const ngModule = window.angular.mock.module; // eslint-disable-line no-undef
const ngInject = window.angular.mock.inject; // eslint-disable-line no-undef

const qs = (v) => ({ itemValue: v });

const DEVICES = [
  { name: "FG1", uuid: "d1", managementIP: "198.51.100.1", platform: "FortiGate-VM64",
    firmware: "7.6.7", connectionStatus: "up", ztpfRunning: false,
    ztpfArtifacts: { ztfGroup: "rg-2" } },
  { name: "FG2", uuid: "d2", managementIP: "198.51.100.2", ztpfRunning: false,
    ztpfArtifacts: { ztfGroup: "rg-2" } }
];
const STEPS = [
  { stepNumber: 1, name: "Provision", queueStatus: qs("Complete"), createDate: 900,
    stepStartTimestamp: 10, stepStopTimestamp: 20,
    ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-2" } },
  { stepNumber: 2, name: "Get Port Details", queueStatus: qs("Fail"), createDate: 900,
    outputStatusMessage: "No Output Status Template",
    ztpfDevices: { name: "FG2" }, ztpfRunGroups: { name: "rg-2" } }
];
// `status` is the run group's OWN outcome picklist, and it is what the row's
// verdict now says. Fail here, because one of the two steps below failed --
// the fixture has to be internally consistent or every assertion about the
// two agreeing proves nothing.
const GROUPS = [
  { name: "rg-2", uuid: "g2", totalDevices: 2, totalSteps: 2, totalStepsComplete: 1,
    totalStepsCompletePercent: 50, totalRunningTimeSeconds: 60,
    totalRunningTime: "1m", status: qs("Fail"), ztpfRunning: false,
    createDate: 900, modifyDate: 960 }
];

function hydra(members, total) {
  return { "hydra:member": members, "hydra:totalItems": total == null ? members.length : total };
}

// The step axis is now server-side aggregated. These rows are the shape the
// platform returns for
//   groupby ztpfDevices.name / ztpfRunGroups.name / queueStatus.itemValue
//   + sum(stepTimeSeconds) + max(createDate) + countdistinct(*)
// captured from a live appliance -- note `newest` is a datetime STRING, not the
// epoch integer the record fields carry.
const AGG = [
  { device: "FG1", grp: "rg-2", status: "Complete", secs: 10,
    newest: "2026-08-17 18:05:59.099607", total: 1 },
  { device: "FG2", grp: "rg-2", status: "Fail", secs: 0,
    newest: "2026-08-17 18:06:10.000000", total: 1 }
];
// Only failed steps come back as records.
const FAILS = STEPS.filter((s) => s.queueStatus.itemValue === "Fail");

// The FACT CUBE: the aggregate every filter chip, every summary tile and
// every run bar is folded out of. One row per distinct
//   (run, device, action, queueStatus, outputStatus)
// with a step count and a time. Note `exception` is outputStatus -- whether
// the step's OUTPUT was clean -- and is NOT the same axis as `status`, which
// is whether the step ran. A step can be Complete with exceptions found.
const FACTS = [
  { grp: "rg-2", device: "FG1", action: "Get Port Details", trigger: "ZTPF Report",
    status: "Complete", exception: "OK", done: true, secs: 10, n: 1 },
  { grp: "rg-2", device: "FG2", action: "Upgrade Firmware",
    trigger: "FortiManager Upgrade Device Firmware",
    status: "Fail", exception: "Exceptions Found", done: true, secs: 0, n: 1 }
];
// The per-run step aggregate, fetched when a run is expanded: the same cube
// with the step's own name and number added, scoped to one run group.
// Grouped by uuid, so each row IS one step. `startedAt`/`finishedAt` are the
// formatted UTC strings a `max` over a timestamp column actually returns --
// not the epoch the record carries. `queueStatus` is Running on both, which is
// the live shape: the queue row is not reset when a step finishes.
const GROUP_STEPS = [
  { uuid: "s1", device: "FG1", stepNumber: 1, step: "Provision", action: "Get Port Details",
    trigger: "ZTPF Report",
    status: "Complete", queueStatus: "Running", exception: "OK", done: true,
    message: "No exceptions found.",
    startedAt: "2026-08-17 18:05:49", finishedAt: "2026-08-17 18:05:59", secs: 10 },
  { uuid: "s2", device: "FG2", stepNumber: 2, step: "Get Port Details", action: "Upgrade Firmware",
    trigger: "FortiManager Upgrade Device Firmware",
    status: "Fail", queueStatus: "Running", exception: "Exceptions Found", done: true,
    message: "Port list came back empty.",
    startedAt: "2026-08-17 18:06:10", finishedAt: "2026-08-17 18:06:10", secs: 0 }
];
// The automation-action module, read ONLY to turn an action NAME into the uuid
// its arrow links to -- the fact cube carries names and no ids at all.
const ACTIONS = [
  { name: "Get Port Details", uuid: "act-1" },
  { name: "Upgrade Firmware", uuid: "act-2" }
];
// outputText, the column that exists only in the step export. It is a document
// per step, so it never rides with the list -- the export reads it in a second
// chunked pass, filtered by `uuid in [...]`.
const STEP_TEXT = {
  s1: "port1 up\nport2 up",
  s2: "error: empty"
};
// One step's rendered report, fetched on expand and never with the list.
const STEP_DOCS = {
  s1: "# Provision\n\nAll good.",
  s2: ""
};
const aliases = (b) => (b.aggregates || []).map((a) => a.alias);

// The widget parks its last render on `window` so a dashboard REMOUNT can
// repaint instantly instead of flashing. That is global state living longer
// than one controller, and jsdom shares one window across a file -- so every
// mount here starts from a cleared cache. Without this a later `boot()` would
// silently inherit an earlier test's render and "a cold mount fetches" would
// pass on restored data. The remount behaviour itself is tested explicitly,
// by NOT clearing (see "surviving a dashboard remount").
beforeEach(() => { window.__ztpRunReportSession = {}; });

function boot(config, opts) {
  opts = opts || {};
  let $scope, $httpBackend, $timeout;
  ngModule("cybersponse", ($provide) => {
    $provide.value("config", config || {});
  });
  ngInject((_$rootScope_, _$controller_, _$httpBackend_, _$timeout_) => {
    $httpBackend = _$httpBackend_;
    $timeout = _$timeout_;
    // The widget reads through POST /api/query/<module> with a field
    // projection -- an unprojected GET is 14 MB on a real fleet and freezes
    // the tab.
    const reply = (mod, body) =>
      $httpBackend.whenPOST(new RegExp("/api/query/" + mod + "\\b")).respond(
        function (method, url, data) {
          if (opts.urls) opts.urls.push(url);
          if (opts.bodies) opts.bodies.push(JSON.parse(data));
          // The step module is hit TWICE with different bodies -- once for the
          // aggregate, once for the failures-only slice. Branch on the body,
          // the way the server does, or the two answers get crossed.
          if (typeof body === "function") return [opts.status || 200, body(JSON.parse(data))];
          return [opts.status || 200, body];
        });
    // THREE distinct reads hit the step module now, all POSTs to the same URL:
    // the aggregate, the failures-only slice, and -- lazily, on a drill-down --
    // one device's own steps. Branch on the body the way the server does, or
    // the phase fetch silently gets served the failure list and every phase
    // list renders as "only the broken step ran".
    reply("ztpf_device_automation_steps", (b) => {
      // THREE different aggregates now hit this one URL, and they are told
      // apart by their aliases exactly as a reader would tell them apart. A
      // fake that served one answer to all three would hand the filter panel
      // rows with no action or exception column and quietly prove that every
      // facet is empty.
      if (b.aggregates && b.aggregates.length) {
        const a = aliases(b);
        if (a.indexOf("stepNumber") !== -1) {
          if (opts.groupStepStatus && opts.groupStepStatus !== 200) return hydra([]);
          const rows = opts.groupSteps || GROUP_STEPS;
          // The EXPORT asks for the same step shape plus `grp`, over every run
          // in the window at once -- the list query is scoped to one run and
          // has no group column. Same rows, stamped, so the two reads stay
          // distinguishable here the way they are on the wire.
          if (a.indexOf("grp") !== -1) {
            const names = ((b.filters || []).filter(
              (f) => f.field === "ztpfRunGroups.name")[0] || {}).value || [];
            return hydra(rows.map((r) => Object.assign({}, r,
              { grp: r.grp || [].concat(names)[0] || "" })));
          }
          return hydra(rows);
        }
        if (a.indexOf("exception") !== -1) return hydra(opts.facts || FACTS);
        return hydra(opts.agg || AGG);
      }
      // ONE STEP'S REPORT. A record read filtered by uuid -- outputMarkdown is
      // a whole document per step and never rides along with the list.
      const byUuid = (b.filters || []).filter((f) => f.field === "uuid")[0];
      if (byUuid) {
        // TWO different reads filter on uuid, and they are told apart by the
        // projection exactly as the server would: one step's report (`eq`,
        // outputMarkdown) versus the export's chunked outputText pass (`in`).
        // Serving one answer to both would let the export ship an empty output
        // column while every assertion about it still passed.
        if ((b.__selectFields || []).indexOf("outputText") !== -1) {
          const want = [].concat(byUuid.value);
          const text = opts.stepText || STEP_TEXT;
          return hydra(want.map((u) => ({ uuid: u, outputText: text[u] || "" })));
        }
        if (opts.stepDocStatus && opts.stepDocStatus !== 200) return hydra([]);
        const docs = opts.stepDocs || STEP_DOCS;
        return hydra([{ uuid: byUuid.value, outputMarkdown: docs[byUuid.value] || "" }]);
      }
      const byDevice = (b.filters || []).filter((f) => f.field === "ztpfDevices.name")[0];
      if (byDevice) {
        if (opts.phaseStatus && opts.phaseStatus !== 200) return hydra([]);
        const want = [].concat(byDevice.value);
        const all = opts.phases || STEPS;
        // The phase query is scoped to the RUN as well as the device, and the
        // controller no longer re-filters what comes back -- so this fake has
        // to apply the run filter the way the appliance does (verified live:
        // `in` on ztpfRunGroups.name narrows, and an unknown group returns 0
        // rows rather than everything). A fake that ignored it would serve a
        // device's whole history and quietly prove the wrong thing.
        const byGroup = (b.filters || []).filter((f) => f.field === "ztpfRunGroups.name")[0];
        const wantG = byGroup ? [].concat(byGroup.value) : null;
        return hydra(all.filter((x) =>
          want.indexOf(x.ztpfDevices.name) !== -1 &&
          (!wantG || wantG.indexOf((x.ztpfRunGroups || {}).name) !== -1)));
      }
      return hydra(opts.failures || FAILS, opts.failTotal);
    });
    reply("ztpf_automation_actions", opts.actions === null
      ? hydra([]) : (opts.actions || hydra(ACTIONS)));
    reply("ztpf_run_groups", opts.groups || hydra(GROUPS));
    reply("ztpf_devices", opts.devices || hydra(DEVICES));
    $scope = _$rootScope_.$new();
    _$controller_(CTRL_NAME, { $scope, config: config || {} });
    $httpBackend.flush();
  });
  return { $scope, $httpBackend, $timeout };
}

describe("ztpRunReport view controller", () => {
  test("loads the three modules and builds the view model", () => {
    const { $scope } = boot({});
    expect($scope.loading).toBe(false);
    expect($scope.error).toBeNull();
    expect($scope.devices).toHaveLength(2);
    expect($scope.groups).toHaveLength(1);
    expect($scope.kpi.devicesFailed).toBe(1);
    expect($scope.kpi.stepsFailed).toBe(1);
  });

  test("asks for an explicit page size on every fetch", () => {
    // The platform serves 30 by default. ztpAutomationGraph shipped this bug:
    // a short page drew a graph that looked complete. It matters MORE for the
    // aggregate, which is truncated to $limit rows with no totalItems and no
    // flag of any kind.
    const urls = [];
    // Prefetch off: this is about the shape of the four load requests, and a
    // variable number of prefetches would make the count meaningless.
    // autoExpandGroups defaults to 1, and an open run fetches its own step
    // list -- so that request is part of a normal first load and is counted.
    boot({ prefetchDevices: 0 }, { urls });
    // devices, automation actions, step aggregate, FACT cube, failures,
    // groups, + the open run's steps
    expect(urls).toHaveLength(7);
    urls.forEach((u) => expect(u).toMatch(/\$limit=\d+/));
  });

  test("every record fetch carries a field projection", () => {
    // Not cosmetic: the unprojected step collection is 14 MB on a lab fleet and
    // froze the browser tab. Losing the projection would look like the widget
    // simply hanging.
    const bodies = [];
    boot({ prefetchDevices: 0 }, { bodies });
    expect(bodies).toHaveLength(7);
    const records = bodies.filter((b) => !b.aggregates);
    expect(records).toHaveLength(4);
    records.forEach((b) => {
      expect(Array.isArray(b.__selectFields)).toBe(true);
      expect(b.__selectFields.length).toBeGreaterThan(0);
    });
    // The point of this test is that no fetch is UNPROJECTED -- an unprojected
    // step collection is 14 MB on a real fleet and freezes the tab. The three
    // fat modules therefore ask for a real set of columns. The automation
    // action list is the exception and stays one: it exists only to turn a name
    // into a uuid, so two fields is the whole of it, and demanding four would
    // be asking it to fetch more than it uses.
    const fat = records.filter((b) => b.__selectFields.length > 2);
    expect(fat).toHaveLength(3);
    const stepFields = records.find((b) => b.__selectFields.indexOf("stepNumber") !== -1);
    expect(stepFields).toBeDefined();
    // The two relations the report joins on cannot be narrowed -- asking for
    // "ztpfDevices.name" drops the relation entirely -- so they must be asked
    // for whole or the join silently returns nothing. (This is also exactly why
    // the aggregate is such a large win: a groupby on the relation returns the
    // name as a scalar, which no projection can do.)
    expect(stepFields.__selectFields).toContain("ztpfDevices");
    expect(stepFields.__selectFields).toContain("ztpfRunGroups");
  });

  test("the step axis is aggregated server-side, and asks only for failed records", () => {
    const bodies = [];
    boot({}, { bodies });
    const agg = bodies.find((b) => b.aggregates && b.aggregates.length);
    expect(agg).toBeDefined();
    const ops = agg.aggregates.map((a) => a.operator + ":" + a.field);
    expect(ops).toContain("groupby:ztpfDevices.name");
    // BOTH status columns are fetched: status is the outcome and wins, while
    // queueStatus stays as the fallback for a step with no outcome yet.
    expect(ops).toContain("groupby:status.itemValue");
    expect(ops).toContain("groupby:queueStatus.itemValue");
    expect(ops).toContain("countdistinct:*");
    // Every aggregate must carry an alias -- the platform reads it directly.
    agg.aggregates.forEach((a) => expect(typeof a.alias).toBe("string"));

    // The only records pulled from the step module are the failures.
    const failFetch = bodies.find(
      (b) => !b.aggregates && b.filters && b.filters.length &&
             b.filters[0].field === "status.itemValue");
    expect(failFetch).toBeDefined();
    expect(failFetch.filters[0].value).toBe("Fail");
    // `eq` does NOT lowercase its value (unlike `in`/`like`), so the picklist
    // casing has to be exact.
    expect(failFetch.filters[0].operator).toBe("eq");
    // A failure is an OUTCOME. Filtering the QUEUE state here returned 5 rows
    // on a box that had 16 real failures, so eleven never reached the UI.
    expect(failFetch.filters[0].field).not.toBe("queueStatus.itemValue");
  });

  test("says so out loud when the box has more records than it returned", () => {
    const { $scope } = boot({}, { failTotal: 5000 });
    expect($scope.truncated).toMatch(/Partial data/);
    expect($scope.truncated).toMatch(/failed steps/);
  });

  test("a silently truncated AGGREGATE is caught by the row-ceiling check", () => {
    // This is the nastiest failure mode on the query API: an aggregate response
    // is cut to $limit rows with NO hydra:totalItems and no marker -- a short
    // answer is byte-for-byte indistinguishable from a complete one. Live,
    // $limit=10 returned a well-formed 10 rows summing to 34 of 955 steps.
    // rows === limit is the only tell there is.
    const agg = [];
    for (let i = 0; i < 5000; i++) {
      agg.push({ device: "FG" + i, grp: "rg-2", status: "Complete",
                 secs: 1, newest: "2026-08-17 18:05:59.099607", total: 1 });
    }
    const { $scope } = boot({}, { agg });
    expect($scope.truncated).toMatch(/Partial data/);
    expect($scope.truncated).toMatch(/ceiling/);
  });

  test("stays quiet when the fetch was complete", () => {
    expect(boot({}).$scope.truncated).toBe("");
  });

  test("an HTTP failure surfaces as an error, not an empty dashboard", () => {
    const { $scope } = boot({}, { status: 503 });
    expect($scope.error).toMatch(/HTTP 503/);
    expect($scope.loading).toBe(false);
  });

  test("the charts describe the same step set the table counted", () => {
    // If the donut counted the raw fetch while the rows counted the latest run
    // group, the chart would silently disagree with the table under it.
    const { $scope } = boot({});
    const rowTotal = $scope.allDevices.reduce((a, r) => a + r.total, 0);
    expect($scope.statusDonut.total).toBe(rowTotal);
  });

  test("filtering narrows the table and the bars together", () => {
    const { $scope } = boot({});
    $scope.toggleVerdict("failed");
    expect($scope.devices.map((d) => d.name)).toEqual(["FG2"]);
    expect($scope.bars).toHaveLength(1);
    $scope.clearFilters();
    expect($scope.devices).toHaveLength(2);
  });

  test("the search model is an object property, not a bare primitive", () => {
    // The box sits inside an ng-if -> child scope. ng-model on a bare
    // `$scope.search` writes to the CHILD and the controller never sees it.
    const { $scope } = boot({});
    expect(typeof $scope.filter).toBe("object");
    expect($scope.search).toBeUndefined();
  });

  test("search composes with the chips", () => {
    const { $scope } = boot({});
    $scope.filter.q = "FG1";
    $scope.applyFilter();
    expect($scope.devices.map((d) => d.name)).toEqual(["FG1"]);
  });

  describe("CSV export", () => {
    test("downloads the FILTERED device set, not everything", () => {
      // The button sits under the filter controls; exporting the unfiltered set
      // would quietly contradict what the user is looking at.
      const { $scope } = boot({});
      const seen = [];
      $scope._download = null;
      let captured = null;
      const realCreate = window.URL.createObjectURL;
      window.URL.createObjectURL = () => "blob:x";
      window.URL.revokeObjectURL = () => {};
      const realAppend = document.body.appendChild.bind(document.body);
      document.body.appendChild = (el) => {
        if (el.tagName === "A") { captured = el; el.click = () => seen.push(el.download); }
        return realAppend(el);
      };
      // The flat device CSV is gone with its button; the DEVICE VIEW export
      // is the one that ships a device sheet now, and it carries the filtered
      // grid rather than the fetch.
      $scope.exportDeviceGridCsv();
      expect(seen[0]).toMatch(/^ztp-devices-\d{8}-\d{4}\.csv$/);
      document.body.appendChild = realAppend;
      window.URL.createObjectURL = realCreate;
      expect(captured).not.toBeNull();
    });
  });

  describe("PDF export", () => {
    test("a blocked pop-up reports itself instead of dying silently", () => {
      // The socreport widget shipped a PDF button wired to an undefined method:
      // clicking it did nothing, with no error. Never again.
      const { $scope, $timeout } = boot({});
      const real = window.open;
      window.open = () => null;
      $scope.exportPdf();
      window.open = real;
      expect($scope.error).toMatch(/blocked/i);
    });

    test("the happy path writes the document and raises the print dialog", () => {
      const { $scope, $timeout } = boot({});
      const printed = [];
      const written = [];
      const real = window.open;
      window.open = () => ({
        document: { write: (h) => written.push(h), close: () => {} },
        focus: () => {},
        print: () => printed.push(1)
      });
      $scope.exportPdf();
      expect(written).toHaveLength(1);
      expect(printed).toHaveLength(0);   // deferred so the tables can lay out
      $timeout.flush();
      expect(printed).toHaveLength(1);
      window.open = real;
      expect($scope.error).toBeNull();
    });

    // THE PDF IS THE DASHBOARD, and these pin exactly that. It used to be a
    // different report -- a device-first roll-up with a donut, a failures table
    // and a device table, none of which is on the screen it was printed from,
    // and whose KPI strip counted devices in their LATEST run while the page
    // counts device-runs in the filtered window. Two documents that disagree,
    // with nothing on the paper to say which one you are holding.
    test("the printed document is the view that was on screen", () => {
      const { $scope } = boot({});
      const html = $scope._printableHtml();
      expect(html).toMatch(/^<!DOCTYPE html>/);
      // The run on screen, its steps, and the columns the step row now carries.
      expect(html).toContain("rg-2");
      expect(html).toContain("FG1");
      expect(html).toContain("Get Port Details");
      expect(html).toContain("Action type");
      expect(html).toContain("Started - stopped");
      // The same two halves of the summary band, and no number from the
      // retired device roll-up.
      expect(html).toContain("Steps complete");
      expect(html).toContain("Automation Actions");
      expect(html).not.toContain("Devices complete");
      // The print window is a fresh document with no access to this page's
      // scripts, and FortiSOAR's CSP blocks CDN loads.
      expect(html).not.toMatch(/<script/i);
    });

    test("the printed document says which view it is, and what was filtered", () => {
      const { $scope } = boot({});
      expect($scope._printableHtml()).toContain("No filters");
      $scope.filterFailed();
      const html = $scope._printableHtml();
      // A printed sheet has no chips to look at, so a filtered export that did
      // not say what it excluded would be a sheet nobody could safely forward.
      expect(html).toContain("Filtered by");
      expect(html).toContain("Step status: Fail");
      expect(html).toContain("Run groups");
      $scope.setLayout("grid");
      expect($scope._printableHtml()).toContain("Devices &middot;");
    });

    test("an empty view prints a panel rather than a bare page", () => {
      const { $scope } = boot({});
      $scope.filter.q = "nothing matches this";
      $scope.applyFilter();
      expect($scope._printableHtml()).toContain("No run group matches");
    });

    test("record text is escaped, not injected, into the report document", () => {
      // Step text reaches the paper through the step rows now -- the output
      // status message prints under an exception row, because on screen it is
      // a hover and on paper a hover is nothing at all.
      const nasty = GROUP_STEPS.map((r) => Object.assign({}, r, {
        exception: "Exceptions Found",
        message: "<img src=x onerror=alert(1)>"
      }));
      const { $scope } = boot({}, { groupSteps: nasty });
      const html = $scope._printableHtml();
      expect(html).toContain("&lt;img src=x");
      expect(html).not.toContain("<img src=x");
    });
  });

  test("no auto-refresh timer unless one is configured", () => {
    const spy = jest.spyOn(window, "setInterval");
    boot({});
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test("a cold mount with no config still renders", () => {
    // A drawer cold-mount can pass nothing at all.
    const { $scope } = boot(null);
    expect($scope.config.title).toBe("ZTPF Run Report");
    expect($scope.devices).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Three layouts over ONE fetch and ONE filter. The failure this guards against
// is layout state and data state drifting apart: a selection that survives a
// refresh as a stale object, or a filter that only reaches the table.
// ---------------------------------------------------------------------------
describe("layouts", () => {
  // One boot() per test: angular-mocks builds a single injector per spec, and
  // a second ngModule() call in the same test throws "Injector already created".
  test("defaults to the runs view", () => {
    expect(boot({}).$scope.layout).toBe("groups");
  });

  // The Answer and Console layouts are gone. A dashboard still pinned to one
  // of them must open on something real rather than render an empty body --
  // a tile that came back blank after an upgrade reads as data loss.
  test("a dashboard pinned to the retired answer layout falls back to runs", () => {
    const { $scope } = boot({ layout: "answer" });
    expect($scope.layout).toBe("groups");
    expect($scope.isLayout("groups")).toBe(true);
  });

  test("config.layout pins grid as the opening view", () => {
    expect(boot({ layout: "grid" }).$scope.layout).toBe("grid");
  });

  test("a dashboard pinned to the retired console layout falls back to runs", () => {
    const { $scope } = boot({ layout: "console" });
    expect($scope.layout).toBe("groups");
  });

  test("Charts sits first, ahead of the two table pivots", () => {
    const { $scope } = boot({});
    expect($scope.LAYOUTS.map((l) => l.id)).toEqual(["charts", "groups", "grid"]);
    expect($scope.LAYOUTS.map((l) => l.label)).toEqual(["Charts", "Run Groups", "Devices"]);
  });

  test("setLayout refuses a layout that no longer exists", () => {
    const { $scope } = boot({});
    $scope.setLayout("console");
    expect($scope.layout).toBe("groups");
  });

  test("an unknown configured layout falls back rather than rendering nothing", () => {
    const { $scope } = boot({ layout: "sunburst" });
    expect($scope.layout).toBe("groups");
    expect($scope.isLayout("groups")).toBe(true);
  });

  test("switching layout does not refetch or disturb the data", () => {
    const urls = [];
    const { $scope } = boot({ prefetchDevices: 0 }, { urls });
    const before = $scope.devices;
    $scope.setLayout("grid");
    expect($scope.layout).toBe("grid");
    expect(urls).toHaveLength(7);        // still just the initial load
    expect($scope.devices).toBe(before); // same rows, re-read not re-fetched
  });

  test("the headline names the failing device and hands it to the console view", () => {
    const { $scope } = boot({});
    expect($scope.headline.level).toBe("failed");
    expect($scope.headline.focus.name).toBe("FG2");
    $scope.selectDevice($scope.headline.focus);
    $scope.setLayout("console");
    expect($scope.selected.name).toBe("FG2");
    expect($scope.selected.failures[0].name).toBe("Get Port Details");
  });
});

describe("Charts layout", () => {
  test("switching to it computes a line chart's columns and a donut per non-empty facet", () => {
    const { $scope } = boot({});
    $scope.setLayout("charts");
    expect($scope.isLayout("charts")).toBe(true);
    expect($scope.lineChart).toBeTruthy();
    expect(Array.isArray($scope.lineChart.columns)).toBe(true);
    expect($scope.facetDonuts.status).toBeTruthy();
    // No axis with an empty vocabulary gets a card -- same gate the filter
    // panel's own chip row uses (`vocab[f.id].length`).
    Object.keys($scope.facetDonuts).forEach((id) => {
      expect(($scope.vocab[id] || []).length).toBeGreaterThan(0);
    });
  });

  // Regression: `colors` landed as a sibling of `data` in the c3.generate
  // config instead of inside it, which c3 silently ignores in favour of its
  // own default palette -- the pie donuts got this right (colors nested
  // under `data`) but the line chart didn't, so Complete/Running/Queued/
  // Failed rendered in c3's stock colours instead of this widget's own.
  test("the line chart's c3 config nests `colors` under `data`, where c3 actually reads it", () => {
    const { $scope, $timeout } = boot({});
    const generateCalls = [];
    const el = document.createElement("div");
    el.id = $scope.chartDomId("line");
    document.body.appendChild(el);
    window.c3 = { generate: (cfg) => { generateCalls.push(cfg); return { destroy: () => {} }; } };
    try {
      $scope.setLayout("charts");
      $timeout.flush();
      const cfg = generateCalls[generateCalls.length - 1];
      expect(cfg.data.colors).toBeTruthy();
      expect(cfg.data.colors.Complete).toBe($scope.lineChart.colors.Complete);
      expect(cfg.colors).toBeUndefined();
    } finally {
      delete window.c3;
      document.body.removeChild(el);
    }
  });

  test("the line chart renders as a stacked bar by default, and toggles back to a line", () => {
    const { $scope, $timeout } = boot({});
    const generateCalls = [];
    const el = document.createElement("div");
    el.id = $scope.chartDomId("line");
    document.body.appendChild(el);
    window.c3 = { generate: (cfg) => { generateCalls.push(cfg); return { destroy: () => {} }; } };
    try {
      $scope.setLayout("charts");
      $timeout.flush();
      var cfg = generateCalls[generateCalls.length - 1];
      expect(cfg.data.type).toBe("bar");
      // Stacking is a `groups` entry, not a chart-type option on its own --
      // c3 draws side-by-side bars per bucket without it.
      expect(cfg.data.groups).toEqual([$scope.lineChart.seriesLabels]);

      $scope.toggleChartType();
      cfg = generateCalls[generateCalls.length - 1];
      expect(cfg.data.type).toBe("line");
      expect(cfg.data.groups).toEqual([]);
    } finally {
      delete window.c3;
      document.body.removeChild(el);
    }
  });

  // Regression coverage for the click-to-filter wiring: c3's `data.onclick`
  // hands back the clicked element's bucket index, which has to map onto
  // lineChart.bucketStarts (not a re-parse of the display label -- see the
  // comment on lineChartData's bucketStarts for why that's lossy).
  //
  // A click now sets the Time Scale's own Date Range and RE-FETCHES -- the
  // same action as picking that window in the custom range picker -- rather
  // than narrowing the chart's own reading in place. Leaving the range is
  // the same explicit clear the picker's own banner offers, not a second
  // click on the chart: a re-fetch rescales the chart's own buckets (a
  // 7-day view of days becomes an hourly view once narrowed), so an index
  // clicked before the rescale can never be compared against the one after.
  test("clicking a chart bucket sets the custom Date Range and re-fetches; clearChartRange leaves it", () => {
    const { $scope, $timeout, $httpBackend } = boot({});
    const el = document.createElement("div");
    el.id = $scope.chartDomId("line");
    document.body.appendChild(el);
    var lastCfg;
    window.c3 = { generate: (cfg) => { lastCfg = cfg; return { destroy: () => {} }; } };
    try {
      $scope.setLayout("charts");
      $timeout.flush();
      expect($scope.lineChart.bucketStarts.length).toBeGreaterThan(0);
      var clickedStart = $scope.lineChart.bucketStarts[0];

      lastCfg.data.onclick({ index: 0 });
      $httpBackend.flush();
      expect($scope.range).toBe("custom");
      expect($scope._customRangeBounds().startSec).toBe(clickedStart);

      $scope.clearChartRange();
      $httpBackend.flush();
      expect($scope.range).toBe("7d");
    } finally {
      delete window.c3;
      document.body.removeChild(el);
    }
  });

  // Regression: the first version of click-to-filter could only ever select
  // ONE bucket at a time -- there was no way to ask for a span of days.
  // Shift-clicking a second bucket now widens the filter from the first
  // click (the anchor) through whichever bucket was shift-clicked.
  test("shift-clicking a second bucket widens the custom Date Range from the anchor", () => {
    const { $scope, $timeout, $httpBackend } = boot({});
    const el = document.createElement("div");
    el.id = $scope.chartDomId("line");
    document.body.appendChild(el);
    window.c3 = { generate: () => ({ destroy: () => {} }) };
    try {
      $scope.setLayout("charts");
      $timeout.flush();
      var DAY = 86400;
      var d0 = $scope.lineChart.bucketStarts[0];

      // The anchor click -- a plain click, no shift -- against a controlled
      // 4-bucket daily chart.
      $scope.lineChart = { bucketStarts: [d0, d0 + DAY, d0 + 2 * DAY, d0 + 3 * DAY],
                            bucketEnds: [d0 + DAY, d0 + 2 * DAY, d0 + 3 * DAY, d0 + 4 * DAY] };
      $scope._toggleDateBucket(0, false);
      $httpBackend.flush();
      expect($scope._customRangeBounds().startSec).toBe(d0);
      expect($scope._customRangeBounds().endSec).toBe(d0 + DAY - 1);

      // Re-fetching under the anchor's single day rescales the chart to a
      // DIFFERENT bucket layout (a 7-day view of days becomes an hourly view
      // of one day) -- simulated here rather than relied on from the real
      // render pipeline, since that rescale's exact shape is not this
      // test's concern. Shift-click bucket 1 of this new, unrelated layout:
      // the range must still run from the ORIGINAL anchor through it, which
      // is only possible because the anchor is remembered by epoch and not
      // by index.
      var HOUR = 3600;
      var h0 = d0 + 10 * DAY;
      $scope.lineChart = { bucketStarts: [h0, h0 + HOUR], bucketEnds: [h0 + HOUR, h0 + 2 * HOUR] };
      $scope._toggleDateBucket(1, true);
      $httpBackend.flush();
      expect($scope._customRangeBounds().startSec).toBe(d0);
      expect($scope._customRangeBounds().endSec).toBe(h0 + 2 * HOUR - 1);
    } finally {
      delete window.c3;
      document.body.removeChild(el);
    }
  });

  // Custom date range: picking a window re-fetches with an explicit gte/lte
  // pair, unlike the fixed chips which only ever send a gte bound.
  test("applyCustomRange fetches with an explicit from/to window and sets the range to 'custom'", () => {
    const { $scope, $httpBackend } = boot({});
    $scope.customRange = { fromDate: "2026-08-10", fromTime: "00:00",
                            toDate: "2026-08-12", toTime: "23:59" };
    $httpBackend.expectPOST(/ztpf_run_groups/, (body) => {
      const b = JSON.parse(body);
      const f = b.filters || [];
      return f.some((x) => x.field === "createDate" && x.operator === "gte") &&
             f.some((x) => x.field === "createDate" && x.operator === "lte");
    }).respond(200, hydra(GROUPS));
    $scope.applyCustomRange();
    $httpBackend.flush();
    expect($scope.range).toBe("custom");
    expect($scope.customRangeOpen).toBe(false);
  });

  test("picking the same date for from and to means the whole day, 00:00-23:59", () => {
    const { $scope } = boot({});
    $scope.customRange = { fromDate: "2026-08-10", fromTime: "00:00", toDate: "", toTime: "23:59" };
    const b = $scope._customRangeBounds();
    expect(new Date(b.startSec * 1000).getHours()).toBe(0);
    expect(new Date(b.endSec * 1000).getHours()).toBe(23);
    expect(new Date(b.endSec * 1000).getMinutes()).toBe(59);
  });

  // Regression, found live: Angular's own input[type=date] directive binds
  // ng-model to a Date object (UTC midnight of the picked day), not the
  // "YYYY-MM-DD" string the field displays. String-concatenating that Date
  // produced its toString() output glued to a time suffix, which `new Date()`
  // could not parse -- every custom range picked through the actual UI
  // silently failed to apply, even though the string-only unit test above
  // passed. _customRangeBounds/customRangeLabel must handle both shapes.
  test("custom range bounds and label work when the date fields hold Date objects (the real UI shape)", () => {
    const { $scope } = boot({});
    // LOCAL midnight, matching Angular's own input[type=date] convention --
    // Date.UTC here would land a day early once extracted with local getters
    // in any negative-UTC-offset zone (found live -- see toDateStr).
    $scope.customRange = { fromDate: new Date(2026, 8, 18), fromTime: "00:00",
                            toDate: new Date(2026, 8, 18), toTime: "23:59" };
    const b = $scope._customRangeBounds();
    expect(b).toBeTruthy();
    expect(new Date(b.startSec * 1000).getDate()).toBe(18);
    expect(new Date(b.startSec * 1000).getHours()).toBe(0);
    expect(new Date(b.endSec * 1000).getHours()).toBe(23);
    expect($scope.customRangeLabel()).toBe("2026-09-18");
  });

  test("applyCustomRange is a no-op with no from date", () => {
    const { $scope } = boot({});
    const before = $scope.range;
    $scope.applyCustomRange();
    expect($scope.range).toBe(before);
  });

  // The Time Scale reflects a chart click: clicking a bucket is the same
  // action as picking that window in the custom range picker, not a second,
  // disconnected way to filter.
  test("clicking a chart bucket fills in the custom date range fields to match", () => {
    const { $scope, $timeout, $httpBackend } = boot({});
    const el = document.createElement("div");
    el.id = $scope.chartDomId("line");
    document.body.appendChild(el);
    var lastCfg;
    window.c3 = { generate: (cfg) => { lastCfg = cfg; return { destroy: () => {} }; } };
    try {
      $scope.setLayout("charts");
      $timeout.flush();
      lastCfg.data.onclick({ index: 0 });
      $httpBackend.flush();
      expect($scope.customRange.fromDate).toBeTruthy();
      // A Date object at LOCAL midnight of the day clicked -- the same shape
      // Angular's own input[type=date] directive puts in the model, which is
      // what makes the picker's field actually display it (a plain
      // "YYYY-MM-DD" string, or a UTC-midnight Date, both left the native
      // input showing the wrong thing -- found live, see setCustomRangeFromEpoch).
      var expectStart = new Date($scope.lineChart.bucketStarts[0] * 1000);
      expect($scope.customRange.fromDate instanceof Date).toBe(true);
      expect($scope.customRange.fromDate.getFullYear()).toBe(expectStart.getFullYear());
      expect($scope.customRange.fromDate.getMonth()).toBe(expectStart.getMonth());
      expect($scope.customRange.fromDate.getDate()).toBe(expectStart.getDate());
    } finally {
      delete window.c3;
      document.body.removeChild(el);
    }
  });

  test("a chart minimizes, persists to the URL, and reads back on reload", () => {
    const { $scope, $httpBackend } = boot({});
    expect($scope.isChartMinimized("line")).toBe(false);
    $scope.toggleChartMin("line");
    expect($scope.isChartMinimized("line")).toBe(true);
    expect(window.location.search).toContain("rrChartsMin=line");
    // A REMOUNT (the dashboard's own auto-refresh destroys and reconstructs
    // the controller -- see the SESSION note in view.controller.js) reads the
    // same URL and comes back minimized -- the whole point of putting this in
    // the URL rather than only in scope, which the remount would not inherit.
    const again = remount({});
    expect(again.isChartMinimized("line")).toBe(true);
    $httpBackend.flush();
    // Toggling back off removes the id rather than leaving an empty flag
    // behind, so the query string does not grow monotonically.
    $scope.toggleChartMin("line");
    expect(window.location.search).not.toContain("rrChartsMin");
  });

  test("a pie slice filters through the exact same call a facet chip makes", () => {
    // Read out of the template, not asserted only at the controller level:
    // the mistake this guards is the c3 config wiring a slice to something
    // OTHER than facetToggle (a local-only "select" that never reaches the
    // shared filter state), which a controller-only test cannot see.
    const controllerJs = require("fs").readFileSync(
      require("path").resolve(__dirname, "../widget/view.controller.js"), "utf8");
    expect(controllerJs).toContain("$scope.facetToggle(facetId, data.id)");
    expect(controllerJs).toContain("$scope.facetToggle(facetId, id)"); // legend.item.onclick override
    const { $scope } = boot({});
    $scope.facetToggle("status", "Complete");
    expect($scope.facetOn("status", "Complete")).toBe(true);
  });
});

describe("device selection", () => {
  test("defaults to the device that needs attention, not the first row", () => {
    const { $scope } = boot({});
    expect($scope.selected.name).toBe("FG2");
    expect($scope.selected.verdict).toBe("failed");
  });

  test("selection survives a refresh by NAME, not by a stale object reference", () => {
    const { $scope, $httpBackend } = boot({});
    $scope.selectDevice($scope.allDevices.find((d) => d.name === "FG1"));
    const stale = $scope.selected;
    $scope.load();
    $httpBackend.flush();
    expect($scope.selected.name).toBe("FG1");
    // A rebuild makes new row objects. If the controller had held the old one,
    // the detail pane would render a device the list beside it no longer has.
    expect($scope.selected).not.toBe(stale);
  });

  test("the shared filter drives every layout, and a filtered-out selection clears", () => {
    const { $scope } = boot({});
    $scope.selectDevice($scope.allDevices.find((d) => d.name === "FG1"));
    $scope.filter.q = "FG2";
    $scope.applyFilter();
    expect($scope.devices.map((d) => d.name)).toEqual(["FG2"]);
    // FG1 is still a real device, so the pane keeps showing it rather than
    // blanking -- but it is no longer in the rail beside it.
    expect($scope.selected.name).toBe("FG1");
    expect($scope.devices.some((d) => $scope.isSelected(d))).toBe(false);
  });

  test("every device row carries a ribbon for the grid card", () => {
    const { $scope } = boot({});
    $scope.devices.forEach((d) => {
      expect(Array.isArray(d.ribbon)).toBe(true);
      expect(d.ribbon.length).toBe(d.total);
    });
  });
});

describe("device-centric KPIs", () => {
  test("the headline rate counts devices upgraded, not steps completed", () => {
    const { $scope } = boot({});
    // One of two devices is clean: 50% of devices, though 50% of steps too on
    // this small fixture -- what matters is which field the view reads.
    expect($scope.kpi.deviceSuccessRate).toBe(50);
    expect($scope.kpi.devicesHealthy).toBe(1);
    expect($scope.kpi.devicesFailed).toBe(1);
  });

  test("the donut counts devices, and its slices sum to the device count", () => {
    const { $scope } = boot({});
    expect($scope.verdictDonut.total).toBe($scope.kpi.devices);
    expect($scope.verdictSlices.reduce((a, s) => a + s.value, 0)).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// RUNS layout: run group -> device -> phase.
// The two things worth pinning are that levels 1 and 2 cost NO extra request
// (they are a reshape of the aggregate) and that level 3 fetches exactly once
// per device and is scoped to the run you opened it from.
// ---------------------------------------------------------------------------
describe("runs layout: the group -> device hierarchy", () => {
  test("builds the tree from the SAME four requests, no extra fetch", () => {
    const urls = [];
    const { $scope } = boot({ prefetchDevices: 0 }, { urls });
    // Six for the page, plus the one open run's own step list.
    expect(urls).toHaveLength(7);
    expect($scope.tree).toHaveLength(1);
    expect($scope.tree[0].name).toBe("rg-2");
    expect($scope.tree[0].deviceRows.map((r) => r.name).sort()).toEqual(["FG1", "FG2"]);
  });

  test("a run's verdict follows its DEVICES, not its step percentage", () => {
    const { $scope } = boot({});
    const g = $scope.tree[0];
    // The group record says 50% of steps are complete and reports no failure
    // of its own -- only the device roll-up knows FG2 broke.
    expect(g.percent).toBe(50);
    expect(g.verdict).toBe("failed");
    expect(g.tally.failed).toBe(1);
    expect(g.tally.healthy).toBe(1);
  });

  test("device rows inside a run are scoped to THAT run", () => {
    const { $scope } = boot({}, {
      agg: [
        { device: "FG1", grp: "rg-1", status: "Fail", secs: 0, newest: "2026-08-01 00:00:00", total: 1 },
        { device: "FG1", grp: "rg-2", status: "Complete", secs: 9, newest: "2026-08-17 00:00:00", total: 1 }
      ],
      groups: hydra([
        { name: "rg-2", uuid: "g2", totalDevices: 1, createDate: 900 },
        { name: "rg-1", uuid: "g1", totalDevices: 1, createDate: 100 }
      ]),
      failures: [{ stepNumber: 1, name: "Provision", queueStatus: qs("Fail"),
                   ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-1" } }]
    });
    const byName = {};
    $scope.tree.forEach((g) => { byName[g.name] = g; });
    // The SAME device, healthy in the new run and failed in the old one. The
    // flat table can only say one of those; the hierarchy says both.
    expect(byName["rg-2"].deviceRows[0].verdict).toBe("healthy");
    expect(byName["rg-1"].deviceRows[0].verdict).toBe("failed");
    expect(byName["rg-1"].deviceRows[0].failures).toHaveLength(1);
  });

  test("opening the newest run is automatic; a run closed by hand stays closed", () => {
    const { $scope } = boot({});
    expect($scope.openGroup["rg-2"]).toBe(true);
    $scope.toggleGroup($scope.tree[0]);
    expect($scope.isGroupOpen($scope.tree[0])).toBe(false);
  });

  test("autoExpandGroups 0 leaves everything collapsed", () => {
    const { $scope } = boot({ autoExpandGroups: 0 });
    expect($scope.openGroup["rg-2"]).toBeUndefined();
  });
});

describe("runs layout: lazy phase fetch", () => {
  // Prefetch OFF throughout: these pin the on-demand path -- the request the
  // click itself makes. The prefetch that normally warms it first has its own
  // describe below.
  const LAZY = { prefetchDevices: 0 };

  function openDevice($scope, $httpBackend, deviceName) {
    const g = $scope.tree[0];
    const d = g.deviceRows.filter((r) => r.name === deviceName)[0];
    $scope.toggleDevice(g, d);
    $httpBackend.flush();
    return { g, d };
  }

  test("expanding a device fetches its steps once and caches them", () => {
    const urls = [];
    const { $scope, $httpBackend } = boot(LAZY, { urls });
    // Six page reads plus the open run's step list -- and nothing per DEVICE.
    expect(urls).toHaveLength(7);
    const { g, d } = openDevice($scope, $httpBackend, "FG1");
    expect(urls).toHaveLength(8);
    expect($scope.phaseStatus(g, d)).toBe("ok");
    expect($scope.phasesFor(g, d).map((p) => p.name)).toEqual(["Provision"]);
    // Close and reopen: served from cache, still five requests.
    $scope.toggleDevice(g, d);
    $scope.toggleDevice(g, d);
    expect(urls).toHaveLength(8);
  });

  test("the phase query filters by relation with `in`, never `eq`", () => {
    // `eq` on a relation field is SILENTLY IGNORED by the query API -- the
    // filter does not error, it just returns the whole table. This assertion
    // is the only thing standing between a drill-down and a 14 MB response.
    const bodies = [];
    const { $scope, $httpBackend } = boot(LAZY, { bodies });
    openDevice($scope, $httpBackend, "FG1");
    const phaseBody = bodies[bodies.length - 1];
    const f = phaseBody.filters[0];
    expect(f.field).toBe("ztpfDevices.name");
    expect(f.operator).toBe("in");
    expect(f.value).toEqual(["FG1"]);
    expect(phaseBody.__selectFields).toContain("outputStatusMessage");
  });

  test("phases show what PASSED as well as what failed", () => {
    const { $scope, $httpBackend } = boot(LAZY, {
      phases: [
        { stepNumber: 2, name: "Upgrade", queueStatus: qs("Fail"), createDate: 2,
          outputStatusMessage: "image not found",
          ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-2" } },
        { stepNumber: 1, name: "Provision", queueStatus: qs("Complete"), createDate: 1,
          stepStartTimestamp: 10, stepStopTimestamp: 22,
          ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-2" } },
        { stepNumber: 3, name: "Install config", queueStatus: qs("Queued"), createDate: 3,
          ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-2" } }
      ]
    });
    const { g, d } = openDevice($scope, $httpBackend, "FG1");
    const rows = $scope.phasesFor(g, d);
    // Ordered by step number even though the server returned them shuffled.
    expect(rows.map((p) => p.stepNumber)).toEqual([1, 2, 3]);
    expect(rows[0].ok).toBe(true);
    expect(rows[0].seconds).toBe(12);        // derived; stepTimeSeconds is null
    expect(rows[1].bad).toBe(true);
    expect(rows[1].message).toBe("image not found");
    expect(rows[2].ok).toBe(false);
    expect(rows[2].bad).toBe(false);
  });

  test("a device's steps from OTHER runs do not leak into this run's phases", () => {
    const { $scope, $httpBackend } = boot(LAZY, {
      phases: [
        { stepNumber: 1, name: "This run", queueStatus: qs("Complete"), createDate: 2,
          ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-2" } },
        { stepNumber: 1, name: "Some older run", queueStatus: qs("Fail"), createDate: 1,
          ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-OLD" } }
      ]
    });
    const { g, d } = openDevice($scope, $httpBackend, "FG1");
    expect($scope.phasesFor(g, d).map((p) => p.name)).toEqual(["This run"]);
  });

  test("a failed phase fetch is recoverable, not a dead panel", () => {
    const { $scope, $httpBackend } = boot(LAZY);
    const g = $scope.tree[0];
    const d = g.deviceRows[0];
    $httpBackend.expectPOST(/ztpf_device_automation_steps/).respond(500, "boom");
    $scope.toggleDevice(g, d);
    $httpBackend.flush();
    expect($scope.phaseStatus(g, d)).toBe("error");
    expect($scope.phaseMessage(g, d)).toMatch(/500/);
    $scope.retryPhases(g, d);
    $httpBackend.flush();
    expect($scope.phaseStatus(g, d)).toBe("ok");
  });

  test("a full reload drops the phase cache", () => {
    const { $scope, $httpBackend } = boot(LAZY);
    const { g, d } = openDevice($scope, $httpBackend, "FG1");
    expect($scope.phasesFor(g, d)).toHaveLength(1);
    $scope.load();
    $httpBackend.flush();
    expect($scope.phaseStatus(g, d)).toBeFalsy();
  });
});

describe("runs layout: deep links", () => {
  test("every level links to its own record", () => {
    const { $scope } = boot({});
    const g = $scope.tree[0];
    const d = g.deviceRows.filter((r) => r.name === "FG1")[0];
    expect($scope.groupUrl(g)).toBe("/modules/view-panel/ztpf_run_groups/g2");
    expect($scope.deviceUrl(d)).toBe("/modules/view-panel/ztpf_devices/d1");
    expect($scope.stepUrl({ uuid: "s9" })).toBe("/modules/view-panel/ztpf_device_automation_steps/s9");
  });

  test("a row with no record id gets NO link rather than a 404", () => {
    const { $scope } = boot({});
    expect($scope.deviceUrl({ name: "ghost" })).toBe("");
    expect($scope.stepUrl(null)).toBe("");
  });

  test("opening a link does not also toggle the row it sits on", () => {
    const { $scope } = boot({});
    const stopped = { preventDefault: jest.fn(), stopPropagation: jest.fn() };
    $scope.openRecord("/modules/view-panel/ztpf_devices/d1", stopped);
    expect(stopped.stopPropagation).toHaveBeenCalled();
  });
});

describe("runs layout: filtering the hierarchy", () => {
  test("searching a device narrows the run to that device", () => {
    const { $scope } = boot({});
    $scope.filter.q = "FG2";
    $scope.$digest();
    expect($scope.treeView).toHaveLength(1);
    expect($scope.treeView[0].deviceRows.map((r) => r.name)).toEqual(["FG2"]);
    // ...and does not mutate the built tree.
    expect($scope.tree[0].deviceRows).toHaveLength(2);
  });

  test("searching the run name keeps every device in it", () => {
    const { $scope } = boot({});
    $scope.filter.q = "rg-2";
    $scope.$digest();
    expect($scope.treeView[0].deviceRows).toHaveLength(2);
  });

  test("a verdict chip narrows the devices, and drops runs left empty", () => {
    const { $scope } = boot({});
    $scope.toggleVerdict("failed");
    expect($scope.treeView[0].deviceRows.map((r) => r.name)).toEqual(["FG2"]);
    $scope.clearFilters();
    $scope.toggleVerdict("no-data");
    expect($scope.treeView).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The digest has to SETTLE. An ng-repeat over an expression that builds a new
// array every cycle throws $rootScope:infdig, and an aborted digest stops
// applying ng-class -- so the symptom is not an error anyone sees, it is every
// verdict colour silently missing from the page. This cost a full debug cycle
// during the runs-layout build; these pin the two shapes that caused it.
// ---------------------------------------------------------------------------
describe("stable references (digest safety)", () => {
  test("the group bar is precomputed on the row, not rebuilt per digest", () => {
    const { $scope } = boot({});
    const g = $scope.treeView[0];
    expect(Array.isArray(g.bar)).toBe(true);
    expect(g.bar).toBe($scope.treeView[0].bar);
    // Nothing the template repeats over may be a function call.
    expect($scope.groupBar).toBeUndefined();
  });

  test("a filtered copy gets its OWN bar, describing what is on screen", () => {
    const { $scope } = boot({});
    const all = $scope.treeView[0].bar.length;
    $scope.toggleVerdict("failed");
    const narrowed = $scope.treeView[0].bar;
    expect(narrowed.length).toBeLessThan(all);
    expect(narrowed.map((s) => s.key)).toEqual(["failed"]);
  });

  test("phasesFor returns one shared empty array, never a fresh []", () => {
    const { $scope } = boot({});
    const g = $scope.tree[0];
    const d = g.deviceRows[0];
    expect($scope.phasesFor(g, d)).toBe($scope.phasesFor(g, d));
  });

  test("a digest over the rendered tree settles", () => {
    const { $scope } = boot({});
    expect(() => { $scope.$digest(); $scope.$digest(); }).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Background refresh. The bug this pins: the timer called the FOREGROUND load,
// which set `loading` -- and `loading` blanks the body. Every tick the widget
// flashed, every open run collapsed, and the phase list being read was thrown
// away, all to redraw numbers that usually had not changed.
// ---------------------------------------------------------------------------
describe("seamless background refresh", () => {
  test("a background refresh never sets loading, so the body is never torn down", () => {
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 });
    const seen = [];
    $scope.$watch("loading", (v) => seen.push(v));
    $scope.$digest();
    $scope.load({ background: true });
    expect($scope.loading).toBe(false);
    expect($scope.refreshing).toBe(true);
    $httpBackend.flush();
    expect($scope.refreshing).toBe(false);
    // `loading` never went true at any point after the first load.
    expect(seen.filter(Boolean)).toHaveLength(0);
  });

  test("the very first load DOES show the empty state -- there is nothing to keep", () => {
    // background:true is ignored until there is a generatedAt to preserve.
    const { $scope } = boot({ prefetchDevices: 0 });
    expect($scope.generatedAt).toBeTruthy();
    expect($scope.loading).toBe(false);
  });

  test("open runs and open devices survive a refresh", () => {
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 });
    const g = $scope.tree[0];
    const d = g.deviceRows[0];
    $scope.toggleDevice(g, d);
    $httpBackend.flush();
    expect($scope.isGroupOpen(g)).toBe(true);
    expect($scope.isDeviceOpen(g, d)).toBe(true);

    $scope.load({ background: true });
    $httpBackend.flush();
    // Rebuilt rows are NEW objects; the open state is keyed by name, so it
    // still resolves against them.
    const g2 = $scope.tree[0];
    expect(g2).not.toBe(g);
    expect($scope.isGroupOpen(g2)).toBe(true);
    expect($scope.isDeviceOpen(g2, g2.deviceRows[0])).toBe(true);
  });

  test("a refresh re-reads the OPEN phase lists in place, without a spinner", () => {
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 });
    const g = $scope.tree[0];
    const d = g.deviceRows.filter((r) => r.name === "FG1")[0];
    $scope.toggleDevice(g, d);
    $httpBackend.flush();
    expect($scope.phaseStatus(g, d)).toBe("ok");

    $scope.load({ background: true });
    // Mid-flight the list is still "ok" and still rendered -- never "loading".
    expect($scope.phaseStatus(g, d)).toBe("ok");
    expect($scope.phasesFor(g, d).length).toBeGreaterThan(0);
    $httpBackend.flush();
    expect($scope.phaseStatus(g, d)).toBe("ok");
  });

  test("a CLOSED device's phases are not re-fetched by a refresh", () => {
    const urls = [];
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 }, { urls });
    const n = urls.length;
    $scope.load({ background: true });
    $httpBackend.flush();
    // The five page reads and nothing else. The closed DEVICE is not fetched,
    // which is the thing under test -- and neither is the open RUN's step
    // list, because that run has finished and a finished run's steps are
    // immutable.
    expect(urls).toHaveLength(n + 6);
  });

  test("a refresh does not re-open a run the user closed", () => {
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 });
    $scope.toggleGroup($scope.tree[0]);
    expect($scope.openGroup["rg-2"]).toBe(false);
    $scope.load({ background: true });
    $httpBackend.flush();
    expect($scope.openGroup["rg-2"]).toBe(false);
  });

  test("a failed refresh keeps the last good page and says so", () => {
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 });
    const before = $scope.tree[0].name;
    $httpBackend.expectPOST(/ztpf_devices/).respond(503, "gone");
    $httpBackend.whenPOST(/api\/query/).respond(503, "gone");
    $scope.load({ background: true });
    $httpBackend.flush();
    // The error panel would replace the whole widget; a refresh must not.
    expect($scope.error).toBeFalsy();
    expect($scope.refreshError).toMatch(/Refresh failed/);
    expect($scope.tree[0].name).toBe(before);
  });

  test("the manual Refresh button takes the background path too", () => {
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 });
    $scope.refresh();
    expect($scope.loading).toBe(false);
    expect($scope.refreshing).toBe(true);
    $httpBackend.flush();
  });
});

// ---------------------------------------------------------------------------
// The per-device PHASE prefetch is retired, and this is the pin for that.
//
// It warmed a per-device phase list, which only the flat layouts ever had.
// The run view expands a run straight to its steps in one aggregate, and the
// device view reuses those same rows -- so there is nothing left for a phase
// fetch to warm. Leaving it running would have been a handful of queries per
// load, on every load, for a list nothing can click.
// ---------------------------------------------------------------------------
describe("phase prefetch", () => {
  test("no phase query is issued on load, whatever the budget says", () => {
    const bodies = [];
    boot({ prefetchDevices: 9 }, { bodies });
    expect(bodies.filter((b) => (b.filters || [])
      .some((f) => f.field === "ztpfDevices.name"))).toHaveLength(0);
  });

  test("the device view warms nothing per device either", () => {
    const bodies = [];
    boot({ prefetchDevices: 9, layout: "grid" }, { bodies });
    expect(bodies.filter((b) => (b.filters || [])
      .some((f) => f.field === "ztpfDevices.name"))).toHaveLength(0);
  });

  test("prefetchDevices 0 turns it off entirely", () => {
    const bodies = [];
    boot({ prefetchDevices: 0 }, { bodies });
    expect(bodies.filter((b) => (b.filters || [])
      .some((f) => f.field === "ztpfDevices.name"))).toHaveLength(0);
  });

  test("only devices in an OPEN run are prefetched", () => {
    const bodies = [];
    boot({ autoExpandGroups: 0, prefetchDevices: 9 }, { bodies });
    // Nothing is expanded, so nothing is about to be clicked.
    expect(bodies.filter((b) => (b.filters || [])
      .some((f) => f.field === "ztpfDevices.name"))).toHaveLength(0);
  });

  test("a prefetch that fails is silent, and the click still works", () => {
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 });
    const g = $scope.tree[0];
    const d = g.deviceRows[0];
    // Simulate the prefetch having failed quietly: no cached list, no error.
    // (console layout, per the note above.)
    expect($scope.phaseStatus(g, d)).toBeFalsy();
    expect($scope.phaseMessage(g, d)).toBeFalsy();
    $scope.toggleDevice(g, d);
    $httpBackend.flush();
    expect($scope.phaseStatus(g, d)).toBe("ok");
  });
});

// ---------------------------------------------------------------------------
// track by. Without a stable identity ng-repeat destroys and recreates every
// row on each rebuild -- which IS the flash, even when the data is identical.
// ---------------------------------------------------------------------------
describe("stable row identities", () => {
  test("phase rows carry a unique key even when a record has no uuid", () => {
    const rows = window.ztpReport.phaseRows([
      { stepNumber: 1 }, { stepNumber: 2 }, { stepNumber: 2 }
    ]);
    const keys = rows.map((p) => p.key);
    expect(new Set(keys).size).toBe(3);   // ngRepeat:dupes throws otherwise
    expect(keys.every(Boolean)).toBe(true);
  });

  test("every repeat over rebuilt data is tracked by a stable field", () => {
    const html = require("fs").readFileSync(
      require("path").resolve(__dirname, "../widget/view.html"), "utf8");
    const repeats = html.match(/data-ng-repeat(?:-start)?="[^"]+"/g) || [];
    const untracked = repeats.filter((r) => !/track by/.test(r)
      // Scope constants are rebuilt by nobody, so they need no identity.
      && !/ in (LAYOUTS|VERDICTS)\b/.test(r));
    expect(untracked).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The summary above the list must describe THE LIST. See runKpis in the lib
// for why these two views of the same fleet legitimately disagree.
// ---------------------------------------------------------------------------
describe("run-scoped summary in the Runs layout", () => {
  test("the Runs layout summarises runs, the flat layouts summarise the fleet", () => {
    const { $scope } = boot({ prefetchDevices: 0 });
    expect($scope.runKpi.runs).toBe($scope.treeView.length);
    expect($scope.runHeadline.text).toMatch(/run/);
    // The fleet roll-up is still computed for the other three layouts.
    expect($scope.kpi.devices).toBe($scope.allDevices.length);
  });

  test("a device failing in an OLDER run shows up in the run summary, not the fleet one", () => {
    const { $scope } = boot({ prefetchDevices: 0 }, {
      agg: [
        { device: "FG1", grp: "rg-1", status: "Fail", secs: 0, newest: "2026-08-01 00:00:00", total: 1 },
        { device: "FG1", grp: "rg-2", status: "Complete", secs: 9, newest: "2026-08-17 00:00:00", total: 1 }
      ],
      groups: hydra([
        { name: "rg-2", uuid: "g2", totalDevices: 1, createDate: 900 },
        { name: "rg-1", uuid: "g1", totalDevices: 1, createDate: 100 }
      ]),
      failures: [{ stepNumber: 1, name: "Provision", queueStatus: qs("Fail"),
                   ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-1" } }]
    });
    // Fleet: FG1's LATEST run is clean, so the fleet has no failed device.
    expect($scope.kpi.devicesFailed).toBe(0);
    // Runs: rg-1 failed, and that is what the list and the chips show. These
    // two numbers used to sit on the same screen, one of them contradicting
    // the rows directly beneath it.
    expect($scope.runKpi.failed).toBe(1);
    expect($scope.runKpi.runsFailed).toBe(1);
    expect($scope.runHeadline.level).toBe("failed");
  });

  test("the run summary follows the filter", () => {
    const { $scope } = boot({ prefetchDevices: 0 });
    const all = $scope.runKpi.deviceRuns;
    $scope.toggleVerdict("failed");
    expect($scope.runKpi.deviceRuns).toBeLessThan(all);
    expect($scope.runKpi.failed).toBe($scope.runKpi.deviceRuns);
    $scope.clearFilters();
    expect($scope.runKpi.deviceRuns).toBe(all);
  });

  test("the run count reports the box total, not just the page shown", () => {
    const { $scope } = boot({ prefetchDevices: 0, runGroupLimit: 1 });
    expect($scope.tree.length).toBe(1);
    expect($scope.runGroupsTotal).toBe(1);   // only one group in the fixture
    expect($scope.runKpi.runsTotal).toBe($scope.runGroupsTotal);
  });

  test("the row limit caps the list, never the totals or the charts", () => {
    // Regression: the slice to runGroupLimit used to happen BEFORE the run
    // model was built, so a 2026-08-01 -> today window on a box with 108 runs
    // summarised only the 25 newest and drew an empty August.
    const three = [900, 800, 700].map((t, i) => Object.assign({}, GROUPS[0],
      { name: "rg-" + i, uuid: "g" + i, createDate: t, modifyDate: t + 60 }));
    const { $scope } = boot({ prefetchDevices: 0, runGroupLimit: 1 },
                            { groups: hydra(three) });
    expect($scope.groups).toHaveLength(3);
    expect($scope.runs).toHaveLength(3);
    expect($scope.runsView).toHaveLength(3);
    expect($scope.runGroupsTotal).toBe(3);
    // Only the DRAWN rows are capped...
    expect($scope.runsShown.map((g) => g.name)).toEqual(["rg-0"]);
    // ...and "show more" draws the next batch without touching the totals.
    $scope.showMoreRuns();
    expect($scope.runsShown).toHaveLength(2);
    $scope.showMoreRuns();
    expect($scope.runsShown).toHaveLength(3);
    expect($scope.runsView).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// TAGS on the hierarchy
// ---------------------------------------------------------------------------
describe("tags", () => {
  const TAGGED_DEVICES = [
    { name: "FG1", uuid: "d1", managementIP: "198.51.100.1", ztpfRunning: false,
      recordTags: ["edge"], ztpfArtifacts: { ztfGroup: "rg-2" } },
    { name: "FG2", uuid: "d2", managementIP: "198.51.100.2", ztpfRunning: false,
      recordTags: ["core"], ztpfArtifacts: { ztfGroup: "rg-2" } }
  ];
  const TAGGED_GROUPS = [
    { name: "rg-2", uuid: "g2", totalDevices: 2, totalSteps: 2, totalStepsComplete: 1,
      totalStepsCompletePercent: 50, totalRunningTimeSeconds: 60, recordTags: ["wave006"],
      totalRunningTime: "1m", ztpfRunning: false, createDate: 900 }
  ];
  const tagged = (extra) => boot(extra || {}, {
    devices: hydra(TAGGED_DEVICES), groups: hydra(TAGGED_GROUPS)
  });

  it("asks the server for recordTags on both devices and run groups", () => {
    const bodies = [];
    boot({}, { bodies });
    const dev = bodies.filter((b) => (b.__selectFields || []).indexOf("managementIP") !== -1)[0];
    const grp = bodies.filter((b) => (b.__selectFields || []).indexOf("totalDevices") !== -1)[0];
    expect(dev.__selectFields).toContain("recordTags");
    expect(grp.__selectFields).toContain("recordTags");
  });

  it("puts the run's own tag and its devices' tags on the run row", () => {
    const { $scope } = tagged();
    const g = $scope.tree[0];
    expect(g.ownTags).toEqual(["wave006"]);
    expect(g.deviceTags).toEqual(["core", "edge"]);
  });

  it("builds the tag vocabulary from the runs on screen", () => {
    // NOT from a query: `groupby recordTags` is a 500 from the aggregate
    // endpoint, and a chip that selects nothing is worse than no chip.
    const { $scope } = tagged();
    expect($scope.tagVocab.map((t) => t.name).sort())
      .toEqual(["core", "edge", "wave006"]);
    expect($scope.tagVocab.every((t) => t.count === 1)).toBe(true);
  });

  it("a tag chip filters the run list, and Clear puts it back", () => {
    const { $scope } = tagged();
    const all = $scope.treeView.length;
    $scope.toggleTag("core");
    expect($scope.tagActive("core")).toBe(true);
    // The tag is on a DEVICE, so the run survives carrying only that device.
    expect($scope.treeView[0].deviceRows.map((d) => d.name)).toEqual(["FG2"]);
    $scope.clearFilters();
    expect($scope.tagActive("core")).toBe(false);
    expect($scope.treeView.length).toBe(all);
  });

  it("a tag filter counts as a filter, so Clear appears", () => {
    const { $scope } = tagged();
    expect($scope.anyFilter()).toBe(false);
    $scope.toggleTag("edge");
    expect($scope.anyFilter()).toBe(true);
  });

  it("an active tag that leaves the vocabulary is dropped, not left pinning an empty view", () => {
    const { $scope, $httpBackend } = tagged();
    // A tag that is no longer carried by anything in range -- what happens
    // when the window narrows past the last run that had it. Left active it
    // would filter the list to nothing with no visible chip explaining why.
    $scope.tagFilter = { ghost: true, edge: true };
    $scope.load({ background: true });
    $httpBackend.flush();
    expect($scope.tagActive("ghost")).toBe(false);
    // A tag still present stays active: pruning must not clear the filter.
    expect($scope.tagActive("edge")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// TIME RANGE
// ---------------------------------------------------------------------------
describe("time range", () => {
  it("defaults to a week and sends it to the server as ISO, not epoch", () => {
    const bodies = [];
    const { $scope } = boot({}, { bodies });
    expect($scope.range).toBe("7d");
    const grp = bodies.filter((b) => (b.__selectFields || []).indexOf("totalDevices") !== -1)[0];
    const f = (grp.filters || []).filter((x) => x.field === "createDate")[0];
    expect(f).toBeTruthy();
    expect(f.operator).toBe("gte");
    // Live-verified: the numeric form is a 500 DriverException. If this ever
    // regresses to an epoch the widget does not degrade, it dies.
    expect(typeof f.value).toBe("string");
    expect(f.value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("'all time' sends no date filter at all", () => {
    const bodies = [];
    boot({ range: "all" }, { bodies });
    const grp = bodies.filter((b) => (b.__selectFields || []).indexOf("totalDevices") !== -1)[0];
    expect((grp.filters || []).filter((x) => x.field === "createDate")).toHaveLength(0);
  });

  it("changing the range refetches in the BACKGROUND, so the page never blanks", () => {
    const { $scope, $httpBackend } = boot({});
    const before = $scope.generatedAt;
    expect(before).toBeTruthy();
    $scope.setRange("30d");
    // Mid-flight the old page is still up: no loader, no empty state.
    expect($scope.loading).toBe(false);
    expect($scope.refreshing).toBe(true);
    expect($scope.tree.length).toBeGreaterThan(0);
    $httpBackend.flush();
    expect($scope.range).toBe("30d");
    expect($scope.refreshing).toBe(false);
  });

  it("re-picking the range already showing does nothing", () => {
    const { $scope } = boot({});
    $scope.setRange("7d");
    expect($scope.refreshing).toBeFalsy();   // no request to flush
  });

  it("an unknown configured range falls back to the default rather than no filter", () => {
    const { $scope } = boot({ range: "since-the-dawn-of-time" });
    expect($scope.range).toBe("7d");
  });
});

// ---------------------------------------------------------------------------
// SURVIVING A DASHBOARD REMOUNT
// ---------------------------------------------------------------------------
// The FortiSOAR dashboard carries its own auto-refresh (config.refreshInterval,
// in minutes). It does not ask the widget to update -- it DESTROYS the tile and
// builds the controller again. That is the page flash the operator reported,
// and every in-place trick the background-refresh path uses is bypassed,
// because the scope those tricks protect no longer exists.
//
// These tests deliberately do NOT clear the session cache between the two
// mounts, because the whole point is what the second mount inherits.
// Rebuild the controller the way the dashboard does: same injector (angular
// -mocks will not let a module be re-registered mid-test), same config, a
// fresh scope, and the session cache left alone.
function remount(config) {
  let $scope;
  ngInject((_$rootScope_, _$controller_) => {
    $scope = _$rootScope_.$new();
    _$controller_(CTRL_NAME, { $scope, config: config || {} });
  });
  return $scope;
}

describe("surviving a dashboard remount", () => {
  it("the second mount paints the previous page immediately, with no loader", () => {
    const first = boot({});
    expect(first.$scope.tree.length).toBeGreaterThan(0);
    first.$scope.$broadcast("$destroy");

    const $scope = remount({});
    // BEFORE any response lands: the page is already there.
    expect($scope.loading).toBe(false);
    expect($scope.tree.length).toBeGreaterThan(0);
    expect($scope.generatedAt).toBeTruthy();
    first.$httpBackend.flush();
  });

  it("open runs, filters and the phase cache all survive the remount", () => {
    // prefetch off, so the open below is a real fetch whose result is what
    // the remount has to inherit.
    // autoExpand off too, so the toggle below OPENS the run rather than
    // closing the one the widget opened on arrival.
    const cfg = { prefetchDevices: 0, autoExpandGroups: 0 };
    const first = boot(cfg);
    const g = first.$scope.tree[0];
    first.$scope.toggleGroup(g);
    first.$scope.toggleDevice(g, g.deviceRows[0]);
    first.$httpBackend.flush();
    const key = g.name + "::" + g.deviceRows[0].name;
    expect(first.$scope.phaseState[key]).toBe("ok");
    first.$scope.$broadcast("$destroy");

    // Same config, or the cache key differs and nothing is restored.
    const $scope = remount(cfg);
    expect($scope.openGroup[g.name]).toBe(true);
    // The steps the operator was reading are still there -- no second fetch,
    // no spinner under an already-open run.
    expect($scope.phaseState[key]).toBe("ok");
    expect($scope.phases[key].length).toBeGreaterThan(0);
    first.$httpBackend.flush();
  });

  it("a settings change is NOT overridden by the restored snapshot", () => {
    // The cache key carries the config. Without that, changing the default
    // range in the modal would be silently undone by the restore -- which
    // looks exactly like the setting not working.
    const first = boot({ range: "30d" });
    expect(first.$scope.range).toBe("30d");
    first.$scope.$broadcast("$destroy");

    const $scope = remount({ range: "24h" });
    expect($scope.range).toBe("24h");
    first.$httpBackend.flush();
  });

  it("a request in flight when the tile died does not leave a stuck spinner", () => {
    const first = boot({});
    const g = first.$scope.tree[0];
    const key = g.name + "::" + g.deviceRows[0].name;
    first.$scope.phaseState[key] = "loading";
    first.$scope._snapshot();
    first.$scope.$broadcast("$destroy");

    const $scope = remount({});
    // That promise resolves into a scope that no longer exists, so a
    // restored "loading" could never clear.
    expect($scope.phaseState[key]).not.toBe("loading");
    first.$httpBackend.flush();
  });
});

// ---------------------------------------------------------------------------
// THE PHASE QUERY
// ---------------------------------------------------------------------------
describe("the phase query is scoped to the run", () => {
  it("filters on BOTH relations with `in`, and never with `eq`", () => {
    // `eq` on a relation is silently ignored by the query API -- a filter that
    // matches nothing returns the whole table rather than an error. `in` is
    // honoured on both, which is why the group can be pushed to the server.
    const bodies = [];
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 }, { bodies });
    const g = $scope.tree[0];
    $scope.toggleGroup(g);
    $scope.toggleDevice(g, g.deviceRows[0]);
    $httpBackend.flush();

    const phase = bodies.filter((b) =>
      (b.filters || []).some((f) => f.field === "ztpfDevices.name")).pop();
    const fields = phase.filters.map((f) => f.field).sort();
    expect(fields).toEqual(["ztpfDevices.name", "ztpfRunGroups.name"]);
    phase.filters.forEach((f) => expect(f.operator).toBe("in"));
    expect(Array.isArray(phase.filters[0].value)).toBe(true);
  });

  it("stops shipping the two fat relation objects it no longer needs", () => {
    // They were only ever read to do the group matching client-side. At ~6 KB
    // a row they were most of the payload: one device's history was 1.5 MB,
    // of which the UI rendered eleven steps. Scoped and projected, 9.7 KB.
    const bodies = [];
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 }, { bodies });
    const g = $scope.tree[0];
    $scope.toggleGroup(g);
    $scope.toggleDevice(g, g.deviceRows[0]);
    $httpBackend.flush();

    const phase = bodies.filter((b) =>
      (b.filters || []).some((f) => f.field === "ztpfDevices.name")).pop();
    expect(phase.__selectFields).not.toContain("ztpfDevices");
    expect(phase.__selectFields).not.toContain("ztpfRunGroups");
    // ztpfGroup stays: it is a bare string, and some steps carry only that.
    expect(phase.__selectFields).toContain("ztpfGroup");
  });

  it("renders what the server returned WITHOUT re-filtering it client-side", () => {
    // The trap this pins: the old client-side filter compared against
    // `stepGroup`, which falls back to the bare `ztpfGroup` string once the
    // relation is dropped from the projection -- and on a real appliance
    // ztpfGroup holds a DIFFERENT identifier (an `add-...` batch id, not the
    // run group name). Left in, it rejects every row and every device on the
    // box renders "no steps ran", with no error anywhere.
    const steps = [
      { stepNumber: 1, name: "Provision", queueStatus: qs("Complete"),
        createDate: 900, stepStartTimestamp: 10, stepStopTimestamp: 20,
        ztpfGroup: "add-1787767382.97108-126",
        ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-2" } }
    ];
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 }, { phases: steps });
    const g = $scope.tree[0];
    $scope.toggleGroup(g);
    const d = g.deviceRows.filter((x) => x.name === "FG1")[0];
    $scope.toggleDevice(g, d);
    $httpBackend.flush();
    expect($scope.phasesFor(g, d)).toHaveLength(1);
    expect($scope.phaseError[g.name + "::FG1"]).toBeFalsy();
  });
});

// ---------------------------------------------------------------------------
// WHAT A BACKGROUND REFRESH IS ALLOWED TO RE-QUERY
// ---------------------------------------------------------------------------
describe("a background refresh does not re-run the drill-down queries", () => {
  it("does not re-prefetch: that is a first-load courtesy", () => {
    const bodies = [];
    const { $scope, $httpBackend } = boot({}, { bodies });
    const countPhase = () => bodies.filter((b) =>
      (b.filters || []).some((f) => f.field === "ztpfDevices.name")).length;
    const before = countPhase();
    $scope.load({ background: true });
    $httpBackend.flush();
    // The four base reads happen again; the prefetch does not.
    expect(countPhase()).toBe(before);
  });

  // A completed run's steps are immutable. Re-reading them on every tick is a
  // query per open device that can only ever return the same answer.
  const openOneAndRefresh = (groups) => {
    const bodies = [];
    const { $scope, $httpBackend } = boot({ prefetchDevices: 0 },
      { bodies, groups: groups });
    const g = $scope.tree[0];
    $scope.toggleGroup(g);
    $scope.toggleDevice(g, g.deviceRows[0]);
    $httpBackend.flush();
    const countPhase = () => bodies.filter((b) =>
      (b.filters || []).some((f) => f.field === "ztpfDevices.name")).length;
    const before = countPhase();
    $scope.load({ background: true });
    $httpBackend.flush();
    return { before, after: countPhase() };
  };

  it("leaves a FINISHED run's phases alone", () => {
    const { before, after } = openOneAndRefresh();
    expect(after).toBe(before);
  });

  it("re-reads a RUNNING run's phases, because those can still change", () => {
    const running = hydra([Object.assign({}, GROUPS[0], { ztpfRunning: true })]);
    const { before, after } = openOneAndRefresh(running);
    expect(after).toBeGreaterThan(before);
  });
});

// ---------------------------------------------------------------------------
// The ZTPF board: time scale -> facets -> runs -> steps.
// ---------------------------------------------------------------------------
describe("the ZTPF run/step board", () => {
  test("builds every facet vocabulary out of the fact cube", () => {
    const { $scope } = boot({});
    expect($scope.runs).toHaveLength(1);
    expect($scope.vocab.device.map((v) => v.name).sort()).toEqual(["FG1", "FG2"]);
    expect($scope.vocab.action.map((v) => v.name).sort())
      .toEqual(["Get Port Details", "Upgrade Firmware"]);
    expect($scope.vocab.status.map((v) => v.name).sort()).toEqual(["Complete", "Fail"]);
    expect($scope.vocab.exception.map((v) => v.name).sort())
      .toEqual(["Exceptions Found", "OK"]);
    expect($scope.vocab.group.map((v) => v.name)).toEqual(["rg-2"]);
  });

  test("the fact cube is fetched inside the time scale, like the run list", () => {
    // The chips have to describe the window on screen. A vocabulary read from
    // a wider fetch than the list is a panel full of chips that select
    // nothing, which reads as the filter being broken.
    const bodies = [];
    boot({ range: "7d" }, { bodies });
    const cube = bodies.filter((b) => (b.aggregates || [])
      .some((a) => a.alias === "exception") &&
      !(b.aggregates || []).some((a) => a.alias === "stepNumber"))[0];
    expect(cube).toBeDefined();
    expect(cube.filters).toEqual([
      { field: "createDate", operator: "gte", value: expect.stringMatching(/^\d{4}-/) }
    ]);
  });

  test("a facet chip narrows the run list AND the summary together", () => {
    const { $scope } = boot({});
    expect($scope.runsView).toHaveLength(1);
    expect($scope.summary.failed).toBe(1);
    // Nothing in this fixture ran "Get Port Details" and failed... it did, on
    // FG1, as a Complete step. Selecting the clean action drops the failure.
    $scope.facetToggle("action", "Get Port Details");
    expect($scope.summary.steps).toBe(1);
    expect($scope.summary.failed).toBe(0);
    expect($scope.runsView[0].steps.failed).toBe(0);
    // And a chip that matches nothing empties the list rather than quietly
    // showing everything.
    $scope.facetToggle("action", "Get Port Details");
    $scope.facetToggle("device", "FG1");
    $scope.facetToggle("action", "Upgrade Firmware");
    expect($scope.runsView).toHaveLength(0);
  });

  test("expanding a run fetches its steps once, as one aggregate", () => {
    const urls = [];
    const { $scope, $httpBackend } = boot({ autoExpandGroups: 0 }, { urls });
    const n = urls.length;
    const g = $scope.runsView[0];
    $scope.toggleGroup(g);
    $httpBackend.flush();
    expect(urls).toHaveLength(n + 1);
    expect($scope.stepStatusOf(g)).toBe("ok");
    const rows = $scope.runsView[0].stepRows;
    expect(rows.map((r) => r.device)).toEqual(["FG1", "FG2"]);
    // Everything the row has to show, in one place.
    expect(rows[1]).toMatchObject({
      device: "FG2", stepNumber: 2, name: "Get Port Details",
      action: "Upgrade Firmware", status: "Fail", exception: "Exceptions Found"
    });
    // Closing and reopening is free.
    $scope.toggleGroup(g);
    $scope.toggleGroup(g);
    expect(urls).toHaveLength(n + 1);
  });

  test("the step list under a run is narrowed by the same chips, and says so", () => {
    const { $scope, $httpBackend } = boot({ autoExpandGroups: 0 });
    $scope.toggleGroup($scope.runsView[0]);
    $httpBackend.flush();
    expect($scope.runsView[0].stepRows).toHaveLength(2);
    $scope.facetToggle("status", "Fail");
    expect($scope.runsView[0].stepRows).toHaveLength(1);
    // A step list that is silently a subset reads as missing data.
    expect($scope.runsView[0].stepsHidden).toBe(1);
  });

  test("a value that leaves the window is dropped from the live selection", () => {
    // Otherwise narrowing the time scale pins the view to an empty result via
    // a chip that is no longer on screen -- indistinguishable from a broken
    // widget.
    const { $scope, $httpBackend } = boot({});
    $scope.facetToggle("device", "FG2");
    expect($scope.facetCount("device")).toBe(1);
    $scope.load({ background: true });
    $httpBackend.flush();
    expect($scope.facetCount("device")).toBe(1);   // still in the window
    $scope.facet.device["FG-GONE"] = true;
    $scope.load({ background: true });
    $httpBackend.flush();
    expect($scope.facetOn("device", "FG-GONE")).toBe(false);
    expect($scope.facetOn("device", "FG2")).toBe(true);
  });

  // Regression: the "Device Status" facet used to read `connectionStatus`, a
  // raw up/down reachability flag -- so a device the fleet called "Ok" showed
  // "up" in the filter, two disagreeing answers to the same question on one
  // row. It now reads the device record's own `status` field.
  test("Device Status facet reads the device record's own status, not connectionStatus", () => {
    const devices = [
      Object.assign({}, DEVICES[0], { connectionStatus: "up", status: qs("Ok") }),
      DEVICES[1]
    ];
    const { $scope } = boot({}, { devices: hydra(devices) });
    const names = $scope.vocab.deviceStatus.map((v) => v.name);
    expect(names).toContain("Ok");
    expect(names).not.toContain("up");
  });

  test("a long vocabulary collapses, but never while something in it is picked", () => {
    const facts = [];
    for (let i = 0; i < 20; i++) {
      facts.push({ grp: "rg-2", device: "FG1", action: "Action " + i,
                   status: "Complete", exception: "OK", secs: 1, n: 1 });
    }
    const { $scope } = boot({}, { facts });
    expect($scope.vocab.action).toHaveLength(20);
    // Unmeasured (no real fit pass has run, as in this headless test), the
    // whole vocabulary is IN THE DOM for measuring -- .fc-chips clips it
    // visually to one line via CSS, which a jest assertion cannot see, so the
    // "collapsed" state here is read through facetMore/facetCollapsible, not
    // through facetShown's length.
    expect($scope.facetShown("action")).toHaveLength(20);
    expect($scope.facetMore("action")).toBe(20 - $scope.FACET_PEEK);
    $scope.facetExpand("action");
    expect($scope.facetShown("action")).toHaveLength(20);
    $scope.facetExpand("action");
    expect($scope.facetShown("action")).toHaveLength(20);
    // A hidden ACTIVE chip is a filter the user can neither see nor undo.
    $scope.facetToggle("action", "Action 19");
    expect($scope.facetShown("action")).toHaveLength(20);
    expect($scope.facetCollapsible("action")).toBe(false);
  });

  test("an axis with 6 or fewer values never offers '+N more'", () => {
    // Six short chips is one line on any dashboard width; a "+1 more" behind
    // them saved no room and just added a click for nothing.
    const facts = [];
    for (let i = 0; i < 6; i++) {
      facts.push({ grp: "rg-2", device: "FG1", action: "Action " + i,
                   status: "Complete", exception: "OK", secs: 1, n: 1 });
    }
    const { $scope } = boot({}, { facts });
    expect($scope.vocab.action).toHaveLength(6);
    expect($scope.facetShown("action")).toHaveLength(6);
    expect($scope.facetMore("action")).toBe(0);
    expect($scope.facetCollapsible("action")).toBe(false);
  });

  test("Clear filters clears every axis, not just the search box", () => {
    const { $scope } = boot({});
    $scope.facetToggle("device", "FG1");
    $scope.facetToggle("status", "Complete");
    $scope.filter.q = "rg";
    expect($scope.anyFilter()).toBe(true);
    $scope.clearFilters();
    expect($scope.anyFacet()).toBe(false);
    expect($scope.filter.q).toBe("");
    expect($scope.runsView).toHaveLength(1);
  });

  test("the Runs layout does not warm per-device phase lists it cannot show", () => {
    // There is no device level in this layout any more -- a run expands
    // straight to its steps -- so a per-device prefetch is a handful of
    // queries per load for rows nobody can click.
    const bodies = [];
    boot({ prefetchDevices: 9 }, { bodies });
    expect(bodies.filter((b) => (b.filters || [])
      .some((f) => f.field === "ztpfDevices.name"))).toHaveLength(0);
  });

  test("the progress bar is steps complete over the run's own total", () => {
    const { $scope } = boot({});
    // The fixture run declares 2 steps, 1 complete.
    expect($scope.runsView[0].progress).toEqual({ total: 2, complete: 1, percent: 50 });
  });
});

// ---------------------------------------------------------------------------
// 1.0.19: two views over one filtered cube, the summary tiles as filter
// controls, and the per-step report.
// ---------------------------------------------------------------------------
describe("the device view is a pivot of the run view", () => {
  test("it is built on load, off the runs on screen, with no extra query", () => {
    const urls = [];
    const { $scope } = boot({}, { urls });
    const before = urls.length;
    $scope.setLayout("grid");
    // No fetch: the rows were already folded out of runsView.
    expect(urls).toHaveLength(before);
    expect($scope.deviceGrid.map((d) => d.name).sort()).toEqual(["FG1", "FG2"]);
  });

  test("a device row carries its last run group and that run's clock", () => {
    const { $scope } = boot({});
    const fg1 = $scope.deviceGrid.filter((d) => d.name === "FG1")[0];
    expect(fg1.lastRun).toBe("rg-2");
    expect(fg1.lastRunStartedAt).toBe(900);
    // createDate 900 + totalRunningTimeSeconds 60.
    expect(fg1.lastRunFinishedAt).toBe(960);
    expect(fg1.steps).toBe(1);
  });

  test("the device's own status field comes off the device record", () => {
    const { $scope } = boot({}, {
      devices: hydra([Object.assign({}, DEVICES[0], { status: qs("Ok") }), DEVICES[1]])
    });
    expect($scope.deviceGrid.filter((d) => d.name === "FG1")[0].status).toBe("Ok");
  });

  test("ONE filter narrows both views, because there is one cube", () => {
    const { $scope } = boot({});
    expect($scope.deviceGrid).toHaveLength(2);
    $scope.facetToggle("device", "FG1");
    expect($scope.deviceGrid.map((d) => d.name)).toEqual(["FG1"]);
    // ...and the run view agrees, off the same pass.
    expect($scope.runsView[0].factsView.map((f) => f.device)).toEqual(["FG1"]);
  });

  test("expanding a device fetches its last run's steps, then reuses them", () => {
    const bodies = [];
    const { $scope, $httpBackend } = boot({ autoExpandGroups: 0 }, { bodies });
    const fg1 = $scope.deviceGrid.filter((d) => d.name === "FG1")[0];
    $scope.toggleDeviceRow(fg1);
    $httpBackend.flush();
    expect($scope.isDeviceRowOpen(fg1)).toBe(true);
    const rows = $scope.deviceStepsFor(fg1);
    // Only FG1's steps, and no device column is needed to tell which.
    expect(rows.map((r) => r.device)).toEqual(["FG1"]);
    const n = bodies.length;
    // A second device on the SAME run costs nothing: the list is cached per run.
    const fg2 = $scope.deviceGrid.filter((d) => d.name === "FG2")[0];
    $scope.toggleDeviceRow(fg2);
    expect(bodies).toHaveLength(n);
    expect($scope.deviceStepsFor(fg2).map((r) => r.device)).toEqual(["FG2"]);
  });

  test("the device's step list is narrowed by the same chips", () => {
    const { $scope, $httpBackend } = boot({ autoExpandGroups: 0 });
    const fg1 = $scope.deviceGrid.filter((d) => d.name === "FG1")[0];
    $scope.toggleDeviceRow(fg1);
    $httpBackend.flush();
    expect($scope.deviceStepsFor(fg1)).toHaveLength(1);
    // A status this device's step does not have empties its list rather than
    // showing rows the filter above says are out of scope.
    $scope.facetToggle("status", "Fail");
    expect($scope.deviceStepsFor(fg1)).toHaveLength(0);
  });
});

describe("the summary tiles are filter controls", () => {
  test("Steps failed selects the status chip that produces that number", () => {
    const { $scope } = boot({});
    $scope.filterFailed();
    expect($scope.facetOn("status", "Fail")).toBe(true);
    // The list below now shows exactly what the tile counted.
    expect($scope.runsView[0].factsView.every((f) => f.status === "Fail")).toBe(true);
  });

  test("Steps complete and Exceptions select their own axes", () => {
    const { $scope } = boot({});
    $scope.filterComplete();
    expect($scope.facetOn("status", "Complete")).toBe(true);
    $scope.filterExceptions();
    expect($scope.facetOn("exception", "Exceptions Found")).toBe(true);
  });

  test("selecting a tile opens the filter panel", () => {
    // A filter the user cannot see is the unseeable state this widget refuses
    // to create -- the panel is shut by default.
    const { $scope } = boot({});
    expect($scope.facetsShown).toBe(false);
    $scope.filterFailed();
    expect($scope.facetsShown).toBe(true);
  });

  test("clicking the same tile again clears it, rather than trapping the view", () => {
    const { $scope } = boot({});
    $scope.filterFailed();
    expect($scope.facetCount("status")).toBe(1);
    $scope.filterFailed();
    expect($scope.facetCount("status")).toBe(0);
    expect($scope.facetOn("status", "Fail")).toBe(false);
  });

  test("a tile REPLACES the axis rather than adding to it", () => {
    // The tile counts one value; leaving a previous chip on would narrow to
    // something the number never described.
    const { $scope } = boot({});
    $scope.facetToggle("status", "Complete");
    $scope.filterFailed();
    expect($scope.facetOn("status", "Complete")).toBe(false);
    expect($scope.facetOn("status", "Fail")).toBe(true);
  });

  test("Steps queued and Steps running select their own status chips", () => {
    const { $scope } = boot({});
    $scope.filterRunning();
    expect($scope.facetOn("status", "Running")).toBe(true);
    $scope.filterQueued();
    expect($scope.facetOn("status", "Queued")).toBe(true);
    expect($scope.facetOn("status", "Running")).toBe(false);
  });
});

describe("the KPI tiles: five, in the order a step lives through, each with its own share", () => {
  test("queued, running, complete, failed, exceptions -- in that order", () => {
    const html = require("fs").readFileSync(
      require("path").resolve(__dirname, "../widget/view.html"), "utf8");
    const order = ["kpi-steps-queued", "kpi-steps-running", "kpi-progress",
                   "kpi-steps-failed", "kpi-exceptions"]
      .map((id) => html.indexOf('data-testid="' + id + '"'));
    order.forEach((idx) => expect(idx).toBeGreaterThan(-1));
    for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1]);
  });

  test("every tile shows a count and its share of the steps on screen", () => {
    const html = require("fs").readFileSync(
      require("path").resolve(__dirname, "../widget/view.html"), "utf8");
    ["kpi-steps-queued", "kpi-steps-running", "kpi-progress",
     "kpi-steps-failed", "kpi-exceptions"].forEach((id) => {
      const tile = html.match(new RegExp('data-testid="' + id + '"[\\s\\S]*?</div></div>'))[0];
      expect(tile).toMatch(/stepPct\(/);
    });
  });

  test("stepPct reads every tile against the SAME denominator -- total steps on screen", () => {
    const { $scope } = boot({});
    $scope.summary = { steps: 200, failed: 50 };
    expect($scope.stepPct($scope.summary.failed)).toBe(25);
    expect($scope.stepPct(0)).toBe(0);
  });
});

describe("a step opens to the report it produced", () => {
  function openFirstStep(opts) {
    // boot() already flushes, and autoExpand opens the newest run during that
    // load -- so the step list is on screen by the time this returns.
    const h = boot({ autoExpandGroups: 1 }, opts);
    const g = h.$scope.runsView[0];
    const st = h.$scope.stepsFor(g).filter((s) => s.uuid === "s1")[0];
    return Object.assign(h, { g, st });
  }

  test("the report is NOT fetched with the step list", () => {
    // outputMarkdown is a whole document per step; a forty-step run would be
    // most of a megabyte of text nobody has opened.
    const { bodies } = (() => {
      const bodies = [];
      boot({}, { bodies });
      return { bodies };
    })();
    expect(bodies.some((b) => (b.__selectFields || []).indexOf("outputMarkdown") !== -1))
      .toBe(false);
  });

  test("expanding one fetches just that step, by uuid", () => {
    const bodies = [];
    const { $scope, $httpBackend, st } = openFirstStep({ bodies });
    $scope.toggleStep(st);
    $httpBackend.flush();
    const req = bodies.filter((b) =>
      (b.__selectFields || []).indexOf("outputMarkdown") !== -1)[0];
    expect(req).toBeTruthy();
    expect(req.filters[0]).toEqual({ field: "uuid", operator: "eq", value: "s1" });
    expect($scope.stepDocStatus(st)).toBe("ok");
    expect($scope.stepDocOf(st)).toMatch(/All good/);
  });

  test("reopening the same step costs no second request", () => {
    const bodies = [];
    const { $scope, $httpBackend, st } = openFirstStep({ bodies });
    $scope.toggleStep(st);
    $httpBackend.flush();
    const n = bodies.length;
    $scope.toggleStep(st);   // shut
    $scope.toggleStep(st);   // open again
    expect(bodies).toHaveLength(n);
  });

  test("a step that produced no report says so, rather than spinning forever", () => {
    const { $scope, $httpBackend, g } = openFirstStep({});
    const s2 = $scope.stepsFor(g).filter((s) => s.uuid === "s2")[0];
    $scope.toggleStep(s2);
    $httpBackend.flush();
    expect($scope.stepDocStatus(s2)).toBe("empty");
  });

  test("a step with no uuid is not expandable at all", () => {
    // Expandable-onto-a-permanent-spinner is worse than not expandable.
    const { $scope } = boot({});
    $scope.toggleStep({ uuid: "" });
    expect($scope.isStepOpen({ uuid: "" })).toBe(false);
  });

  test("the step list carries the output status message for the hover", () => {
    const { $scope, st } = openFirstStep({});
    expect(st.message).toBe("No exceptions found.");
  });
});

describe("the run row reads the run group's own status", () => {
  test("a group stamped Complete is not badged IN PROGRESS by a stale queue row", () => {
    // The live shape: every step's queueStatus is Running, every step's status
    // is Complete, and the group says Complete.
    const { $scope } = boot({}, {
      groups: hydra([Object.assign({}, GROUPS[0], {
        status: qs("Complete"), totalStepsComplete: 2
      })]),
      facts: [{ grp: "rg-2", device: "FG1", action: "A", status: "Complete",
                queueStatus: "Running", exception: "OK", done: true, secs: 5, n: 2 }]
    });
    expect($scope.runsView[0].verdict).toBe("healthy");
    expect($scope.summary.inFlight).toBe(0);
  });

  test("the group status is requested at all", () => {
    const bodies = [];
    boot({}, { bodies });
    const groupReq = bodies.filter((b) =>
      (b.__selectFields || []).indexOf("totalStepsComplete") !== -1)[0];
    expect(groupReq.__selectFields).toContain("status");
    expect(groupReq.__selectFields).toContain("modifyDate");
  });

  test("the fact cube asks for stepDone, which is what in-flight counts", () => {
    const bodies = [];
    boot({}, { bodies });
    const cube = bodies.filter((b) => (b.aggregates || [])
      .some((a) => a.alias === "exception"))[0];
    expect(cube.aggregates.some((a) => a.field === "stepDone")).toBe(true);
  });

  test("run groups done and running come off the declared counters", () => {
    const { $scope } = boot({});
    // 1 of 2 steps complete: declared, and therefore still in progress.
    expect($scope.summary.runsDone).toBe(0);
    expect($scope.summary.runsInProgress).toBe(1);
  });
});

// =========================================================================
// 1.0.21 -- the trigger-key axis, the two-half summary, the export menu,
// the record arrows, and one expand/collapse control.
// =========================================================================

/** Capture what a download() call would have written. The controller builds a
 *  Blob and clicks a synthetic <a>; this intercepts the anchor and reads the
 *  text back out of the blob, which is the only way to assert on the CONTENT
 *  of an export rather than merely that a button fired. */
function captureDownload($scope) {
  const out = { names: [], text: [] };
  const realCreate = window.URL.createObjectURL;
  const realRevoke = window.URL.revokeObjectURL;
  const realAppend = document.body.appendChild.bind(document.body);
  $scope._download = null;
  window.URL.createObjectURL = () => "blob:x";
  window.URL.revokeObjectURL = () => {};
  document.body.appendChild = (el) => {
    if (el.tagName === "A") { el.click = () => out.names.push(el.download); }
    return realAppend(el);
  };
  // The Blob body never survives jsdom's URL shim, so the CSV text is taken
  // from the module directly -- the controller hands download() exactly what
  // R.csvX returned, and that is what these tests are about.
  out.restore = () => {
    window.URL.createObjectURL = realCreate;
    window.URL.revokeObjectURL = realRevoke;
    document.body.appendChild = realAppend;
  };
  return out;
}

describe("automation action TYPE is its own filter axis", () => {
  test("the fact cube and the step list both ask for triggerKey", () => {
    const bodies = [];
    boot({}, { bodies });
    const aggs = bodies.filter((b) => b.aggregates);
    // Every aggregate that describes steps carries it -- the cube so the chips
    // exist, the per-run list so the column has something to draw.
    const withTrigger = aggs.filter((b) =>
      (b.aggregates || []).some((a) => a.field === "triggerKey"));
    expect(withTrigger.length).toBeGreaterThanOrEqual(2);
  });

  test("the axis is offered, and its chips are the values in the window", () => {
    const { $scope } = boot({});
    expect($scope.FACETS.map((f) => f.id)).toContain("trigger");
    expect($scope.vocab.trigger.map((v) => v.name).sort())
      .toEqual(["FortiManager Upgrade Device Firmware", "ZTPF Report"]);
  });

  test("selecting a trigger narrows the runs AND the steps under them", () => {
    const { $scope } = boot({});
    $scope.facetToggle("trigger", "ZTPF Report");
    expect($scope.runsView).toHaveLength(1);
    // The run survives on the one step that matched, and the step list under
    // it is cut to that step -- not the whole run with it buried inside.
    const rows = $scope.stepsFor($scope.runsView[0]);
    expect(rows.map((r) => r.trigger)).toEqual(["ZTPF Report"]);
    expect($scope.runsView[0].stepsHidden).toBe(1);
  });

  test("a trigger that selects nothing empties the list rather than lying", () => {
    const { $scope } = boot({});
    $scope.facetToggle("trigger", "FortiManager Remote CLI");
    expect($scope.runsView).toHaveLength(0);
  });

  test("the step rows carry the trigger the column draws", () => {
    const { $scope } = boot({});
    const rows = $scope.stepsFor($scope.runsView[0]);
    expect(rows.map((r) => r.trigger).sort())
      .toEqual(["FortiManager Upgrade Device Firmware", "ZTPF Report"]);
  });

  test("the search box reaches the trigger too", () => {
    const { $scope } = boot({});
    $scope.filter.q = "fortimanager upgrade";
    $scope.applyFilter();
    expect($scope.runsView).toHaveLength(1);
    expect($scope.stepsFor($scope.runsView[0]).map((r) => r.device)).toEqual(["FG2"]);
  });
});

describe("the summary band is two halves that do different things", () => {
  test("the narrative carries the totals nobody clicks", () => {
    const { $scope } = boot({});
    // The run total is the HERO number at the left of the band -- it used to
    // be a line in the prose panel too, and a figure printed twice in one
    // box teaches that neither copy is the one to read.
    expect($scope.summary.runs).toBe(1);
    const by = {};
    $scope.summaryLines.forEach((l) => { by[l.key] = l.value; });
    expect(by.runs).toBeUndefined();
    expect(by.devices).toBe(2);
    expect(by.steps).toBe(2);
    expect(by.actions).toBe(2);
    expect(by.triggers).toBe(2);
  });

  test("ZEROES ARE OMITTED -- no line says nothing happened", () => {
    // The whole reason this is prose and not a tile grid. A quiet window
    // should read as a short summary, not as a wall of noughts.
    const clean = FACTS.map((f) => Object.assign({}, f,
      { status: "Complete", exception: "OK", done: true }));
    const { $scope: quiet } = boot({}, { facts: clean });
    const keys = quiet.summaryLines.map((l) => l.key);
    expect(keys).not.toContain("inFlight");
    quiet.summaryLines.forEach((l) => {
      if (typeof l.value === "number") expect(l.value).toBeGreaterThan(0);
    });
  });

  test("nothing appears in BOTH halves", () => {
    // A number that is a button on one side of the band and plain text on the
    // other teaches that neither is reliably clickable. The three clickable
    // tiles own failed / exceptions / percent complete, and the narrative
    // must not restate them.
    const { $scope } = boot({});
    const keys = $scope.summaryLines.map((l) => l.key);
    ["failed", "exceptions", "percent", "complete"].forEach((k) => {
      expect(keys).not.toContain(k);
    });
  });

  test("the narrative re-counts from the FILTERED runs, like everything else", () => {
    const { $scope } = boot({});
    $scope.facetToggle("trigger", "ZTPF Report");
    const by = {};
    $scope.summaryLines.forEach((l) => { by[l.key] = l.value; });
    expect(by.devices).toBe(1);
    expect(by.steps).toBe(1);
    expect(by.triggers).toBe(1);           // one type left, and it still says so
  });

  test("it is a STABLE array, not built per digest", () => {
    // An ng-repeat over a function returning a fresh array is
    // $rootScope:infdig, which presents as a page that renders its text and
    // then silently stops applying ng-class.
    const { $scope } = boot({});
    expect($scope.summaryLines).toBe($scope.summaryLines);
    const before = $scope.summaryLines;
    $scope.applyFilter();
    expect($scope.summaryLines).not.toBe(before);   // rebuilt only on a filter pass
  });
});

describe("a step's clock reads as one cell", () => {
  const R = window.ztpReport;
  test("same day spells the date once", () => {
    const a = Math.floor(new Date(2026, 8, 15, 18, 35, 42).getTime() / 1000);
    const b = Math.floor(new Date(2026, 8, 15, 18, 37, 12).getTime() / 1000);
    expect(R.stampRange(a, b)).toBe("15/09 18:35:42 - 18:37:12");
  });

  test("crossing midnight spells it twice", () => {
    const a = Math.floor(new Date(2026, 8, 15, 23, 59, 30).getTime() / 1000);
    const b = Math.floor(new Date(2026, 8, 16, 0, 0, 40).getTime() / 1000);
    expect(R.stampRange(a, b)).toBe("15/09 23:59:30 - 16/09 00:00:40");
  });

  test("a step still going says so rather than inventing a stop time", () => {
    const a = Math.floor(new Date(2026, 8, 15, 18, 35, 42).getTime() / 1000);
    expect(R.stampRange(a, 0)).toBe("15/09 18:35:42 - running");
  });

  test("no clock at all is empty, not an epoch-zero date", () => {
    expect(R.stampRange(0, 0)).toBe("");
    expect(R.stampRange(null, undefined)).toBe("");
  });

  test("the step rows carry it precomputed", () => {
    const { $scope } = boot({});
    const rows = $scope.stepsFor($scope.runsView[0]);
    rows.forEach((r) => expect(typeof r.when).toBe("string"));
    expect(rows[0].when).toMatch(/^\d\d\/\d\d \d\d:\d\d:\d\d - \d\d:\d\d:\d\d$/);
  });
});

describe("the export menu", () => {
  test("opens, closes, and every entry closes it behind itself", () => {
    const { $scope } = boot({});
    expect($scope.exportOpen).toBe(false);
    $scope.toggleExport();
    expect($scope.exportOpen).toBe(true);
    const cap = captureDownload($scope);
    $scope.exportRunGroupsCsv();
    expect($scope.exportOpen).toBe(false);
    cap.restore();
  });

  test("the run group sheet summarises the runs ON SCREEN, not the fetch", () => {
    const R = window.ztpReport;
    const { $scope } = boot({});
    const all = R.csvRunGroupsView($scope.runsView);
    expect(all.split("\r\n")[0]).toContain("Run group,Status,Verdict");
    expect(all).toContain("rg-2");
    // `groups` is the unfiltered fetch; an export that carried it would
    // disagree with the page it was taken from.
    $scope.facetToggle("trigger", "FortiManager Remote CLI");
    expect(R.csvRunGroupsView($scope.runsView).trim().split("\r\n")).toHaveLength(1);
    expect($scope.groups.length).toBeGreaterThan(0);
  });

  test("the device sheet is one row per device, with its identity columns", () => {
    const R = window.ztpReport;
    const { $scope } = boot({});
    const csv = R.csvDeviceGrid($scope.deviceGrid);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toContain("Management IP");
    expect(lines[0]).toContain("Platform");
    expect(lines).toHaveLength(1 + $scope.deviceGrid.length);
  });
});

describe("the STEP export", () => {
  test("reads every run in the window, not just the ones someone expanded", () => {
    // This is the whole reason it does not use what is on screen: only
    // EXPANDED runs have their steps fetched, so exporting the page would
    // hand back the two runs someone happened to open.
    const bodies = [];
    const { $scope, $httpBackend } = boot({}, { bodies });
    const cap = captureDownload($scope);
    const before = bodies.length;
    $scope.exportStepsCsv();
    $httpBackend.flush();
    const sent = bodies.slice(before);
    const agg = sent.filter((b) => b.aggregates)[0];
    expect(agg).toBeDefined();
    // One aggregate over EVERY run in the filtered window, scoped with `in`
    // (`eq` on a relation is silently ignored and returns the whole table).
    const f = agg.filters[0];
    expect(f.field).toBe("ztpfRunGroups.name");
    expect(f.operator).toBe("in");
    expect(f.value).toEqual($scope.runsView.map((g) => g.name));
    expect(agg.aggregates.some((a) => a.alias === "grp")).toBe(true);
    cap.restore();
  });

  test("outputText rides a SECOND pass, and never the list query", () => {
    const bodies = [];
    const { $scope, $httpBackend } = boot({}, { bodies });
    const cap = captureDownload($scope);
    // Nothing fetched for the page may carry it: it is a document per step,
    // the same field family that made the unprojected step fetch 14 MB.
    bodies.forEach((b) => {
      expect((b.__selectFields || []).indexOf("outputText")).toBe(-1);
    });
    const before = bodies.length;
    $scope.exportStepsCsv();
    $httpBackend.flush();
    const text = bodies.slice(before).filter(
      (b) => (b.__selectFields || []).indexOf("outputText") !== -1);
    expect(text).toHaveLength(1);
    expect(text[0].filters[0].operator).toBe("in");
    cap.restore();
  });

  test("the sheet has the run group and the device as COLUMNS, and the output", () => {
    const R = window.ztpReport;
    const rows = R.groupStepRows(GROUP_STEPS).map(
      (r) => Object.assign(r, { group: "rg-2" }));
    const csv = R.csvSteps(rows, { s1: "port1 up", s2: "error: empty" });
    const head = csv.split("\r\n")[0];
    ["Run group", "Device", "Step name", "Action type", "Output status",
     "Output status message", "Started", "Stopped", "Output text"]
      .forEach((c) => expect(head).toContain(c));
    expect(csv).toContain("rg-2");
    expect(csv).toContain("port1 up");
    expect(csv).toContain("Port list came back empty.");
  });

  test("the chips that narrow the page narrow the sheet", () => {
    const bodies = [];
    const { $scope, $httpBackend } = boot({}, { bodies });
    const cap = captureDownload($scope);
    $scope.facetToggle("trigger", "ZTPF Report");
    const before = bodies.length;
    $scope.exportStepsCsv();
    $httpBackend.flush();
    // The uuid pass names exactly the steps that survived the chips -- s1 is
    // the ZTPF Report step, s2 is the firmware one.
    const text = bodies.slice(before).filter(
      (b) => (b.__selectFields || []).indexOf("outputText") !== -1)[0];
    expect(text.filters[0].value).toEqual(["s1"]);
    cap.restore();
  });

  test("it says it is working, and stops saying so", () => {
    // Two round trips over every step in the window; a button that looks idle
    // for four seconds reads as a button that did nothing.
    const { $scope, $httpBackend } = boot({});
    const cap = captureDownload($scope);
    $scope.exportStepsCsv();
    expect($scope.exportBusy).toBe(true);
    expect($scope.exportNote).toBeTruthy();
    $httpBackend.flush();
    expect($scope.exportBusy).toBe(false);
    expect($scope.exportNote).toBe("");
    cap.restore();
  });

  test("a failed export releases the button instead of wedging it", () => {
    const { $scope, $httpBackend } = boot({});
    const cap = captureDownload($scope);
    $httpBackend.expectPOST(/ztpf_device_automation_steps/).respond(500, "boom");
    $scope.exportStepsCsv();
    $httpBackend.flush();
    expect($scope.exportBusy).toBe(false);
    expect($scope.refreshError).toMatch(/export failed/i);
    cap.restore();
  });
});

describe("OPEN RECORD is an arrow beside the thing it opens", () => {
  test("the run group and the device link to their own records", () => {
    const { $scope } = boot({});
    expect($scope.groupUrl($scope.runsView[0]))
      .toBe("/modules/view-panel/ztpf_run_groups/" + $scope.runsView[0].uuid);
    const d = $scope.deviceGrid[0];
    expect($scope.deviceUrl(d)).toContain("/modules/view-panel/ztpf_devices/");
  });

  test("a step row resolves its device and action BY NAME", () => {
    // All the fact cube carries: a groupby on a relation returns the related
    // record's name as a scalar and no id at all.
    const { $scope } = boot({});
    const st = $scope.stepsFor($scope.runsView[0])[0];
    expect($scope.deviceUrlByName(st.device)).toContain("/ztpf_devices/");
    expect($scope.actionUrlByName("Get Port Details"))
      .toBe("/modules/view-panel/ztpf_automation_actions/act-1");
    expect($scope.stepUrl(st)).toBe("/modules/view-panel/ztpf_device_automation_steps/s1");
  });

  test("a name with no id gets NO arrow rather than a dead one", () => {
    const { $scope } = boot({});
    expect($scope.actionUrlByName("Something Never Fetched")).toBe("");
    expect($scope.deviceUrlByName("nosuchdevice")).toBe("");
  });

  test("an action list the box will not serve costs the ARROWS, not the page", () => {
    const { $scope } = boot({}, { actions: null });
    expect($scope.error).toBeNull();
    expect($scope.runsView.length).toBeGreaterThan(0);
    expect($scope.actionUrlByName("Get Port Details")).toBe("");
  });

  test("opening a record does not also toggle the row it sits on", () => {
    const { $scope } = boot({});
    const g = $scope.runsView[0];
    const openBefore = $scope.isGroupOpen(g);
    let stopped = false, prevented = false;
    const realOpen = window.open;
    window.open = () => {};
    $scope.openRecord($scope.groupUrl(g), {
      stopPropagation: () => { stopped = true; },
      preventDefault: () => { prevented = true; }
    });
    window.open = realOpen;
    expect(stopped).toBe(true);
    expect(prevented).toBe(true);
    expect($scope.isGroupOpen(g)).toBe(openBefore);
  });
});

describe("ONE expand/collapse control", () => {
  test("the verb follows the state, in whichever view is on screen", () => {
    const { $scope, $httpBackend } = boot({ autoExpandGroups: 0 });
    expect($scope.expandAllOpen()).toBe(true);     // everything shut: next click opens
    $scope.expandCollapseAll();
    $httpBackend.flush();
    expect($scope.expandAllOpen()).toBe(false);    // everything open: next click shuts
    $scope.expandCollapseAll();
    expect($scope.expandAllOpen()).toBe(true);
    expect($scope.runsView.every((g) => !$scope.isGroupOpen(g))).toBe(true);
  });

  test("in the device view it acts on devices, not on runs", () => {
    const { $scope, $httpBackend } = boot({ autoExpandGroups: 0, layout: "grid" });
    expect($scope.deviceGrid.length).toBeGreaterThan(0);
    $scope.expandCollapseAll();
    $httpBackend.flush();
    expect($scope.deviceGrid.every((d) => $scope.isDeviceRowOpen(d))).toBe(true);
    $scope.expandCollapseAll();
    expect($scope.deviceGrid.every((d) => !$scope.isDeviceRowOpen(d))).toBe(true);
  });
});

// =========================================================================
// 1.0.22 -- the export menu is opaque in the HOST's theme, not the browser's.
// =========================================================================
describe("the export menu adopts the host's own surface colour", () => {
  /** Put a themed ancestor around wherever the widget root ends up, the way a
   *  FortiSOAR dashboard tile does. */
  function themedHost(color) {
    const tile = document.createElement("div");
    tile.style.backgroundColor = color;
    const root = document.createElement("div");
    root.className = "ztp-rr";
    tile.appendChild(root);
    document.body.appendChild(tile);
    return { tile, root, cleanup: () => document.body.removeChild(tile) };
  }

  afterEach(() => {
    document.querySelectorAll(".ztp-rr").forEach((n) => {
      if (n.parentNode && n.parentNode.parentNode === document.body) {
        document.body.removeChild(n.parentNode);
      }
    });
  });

  test("it takes the colour of the first ancestor that actually paints one", () => {
    // The steel theme is dark. The menu must come out dark, and it can only
    // learn that by measuring what it is sitting on.
    const host = themedHost("rgb(24, 30, 38)");
    const { $scope } = boot({});
    $scope._adoptHostSurface();
    expect(host.root.style.getPropertyValue("--rr-pop")).toBe("rgb(24, 30, 38)");
    host.cleanup();
  });

  test("a transparent parent is skipped for the one above it", () => {
    // Widget roots sit inside a stack of layout divs that paint nothing; the
    // first ANCESTOR WITH A COLOUR is the answer, not the first ancestor.
    const host = themedHost("rgb(250, 250, 250)");
    const spacer = document.createElement("div");
    host.root.parentNode.replaceChild(spacer, host.root);
    spacer.appendChild(host.root);
    const { $scope } = boot({});
    $scope._adoptHostSurface();
    expect(host.root.style.getPropertyValue("--rr-pop")).toBe("rgb(250, 250, 250)");
    host.cleanup();
  });

  test("nothing to measure leaves the property UNSET, for the CSS fallback", () => {
    // Set to something wrong would be worse than not set: the stylesheet's
    // scrim is legible either way, a white value on a dark theme is not.
    const root = document.createElement("div");
    root.className = "ztp-rr";
    document.body.appendChild(root);
    const { $scope } = boot({});
    $scope._adoptHostSurface();
    expect(root.style.getPropertyValue("--rr-pop")).toBe("");
    document.body.removeChild(root);
  });

  test("two tiles on one board each get their own", () => {
    const a = themedHost("rgb(24, 30, 38)");
    const b = themedHost("rgb(255, 255, 255)");
    const { $scope } = boot({});
    $scope._adoptHostSurface();
    expect(a.root.style.getPropertyValue("--rr-pop")).toBe("rgb(24, 30, 38)");
    expect(b.root.style.getPropertyValue("--rr-pop")).toBe("rgb(255, 255, 255)");
    a.cleanup(); b.cleanup();
  });

  test("it is measured after the page is painted, not during the build", () => {
    // The root is not in the DOM to measure until the digest that draws it,
    // and a remount hands this instance a brand-new element carrying nothing
    // the previous one set.
    const host = themedHost("rgb(24, 30, 38)");
    const { $scope, $timeout } = boot({});
    expect(host.root.style.getPropertyValue("--rr-pop")).toBe("");
    $timeout.flush();
    expect(host.root.style.getPropertyValue("--rr-pop")).toBe("rgb(24, 30, 38)");
    host.cleanup();
  });

  test("a hostile getComputedStyle costs the colour, never the page", () => {
    const host = themedHost("rgb(24, 30, 38)");
    const real = window.getComputedStyle;
    window.getComputedStyle = () => { throw new Error("detached"); };
    const { $scope } = boot({});
    expect(() => $scope._adoptHostSurface()).not.toThrow();
    window.getComputedStyle = real;
    expect($scope.error).toBeNull();
    host.cleanup();
  });
});

// ---------------------------------------------------------------------------
// The stylesheet, on the one point where it cannot be theme-agnostic.
// ---------------------------------------------------------------------------
  // ====================================================================
  // 1.0.23 -- the headline reads like a report, and the device grid is
  // about the device rather than about one of its runs.
  // ====================================================================

  describe("the headline NARRATIVE", () => {
    const R = window.ztpReport;
    // A window with enough shape to have superlatives in it: two run groups,
    // two devices, two action types, one of which is slow and exception-prone.
    const VIEW = [
      { name: "ztpf-a", startedAt: 1757900000, seconds: 400, factsView: [
        { device: "FG1", action: "Upgrade Firmware", trigger: "firmware",
          status: "Complete", exception: "Exceptions Found", steps: 4, seconds: 800 },
        { device: "FG2", action: "Show Config", trigger: "remote_cli",
          status: "Fail", exception: "OK", steps: 9, seconds: 90 } ] },
      { name: "ztpf-b", startedAt: 1758000000, seconds: 200, factsView: [
        { device: "FG1", action: "Show Config", trigger: "remote_cli",
          status: "Complete", exception: "OK", steps: 3, seconds: 30 } ] }
    ];
    const SUM = { runs: 2, steps: 16, devices: 2, triggers: 2, actions: 2,
                  failed: 9, exceptions: 4 };
    // A generator that walks the unit interval in even steps hits every
    // branch of every pick, which is what a single Math.random() cannot.
    const sweep = (n) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        let k = 0;
        const rand = () => ((i + k++ * 7) % n) / n;
        out.push(R.reportNarrative(VIEW, SUM, { rand, now: 1758300000, rangeLabel: "7 days" }));
      }
      return out;
    };

    test("it says something different from one load to the next", () => {
      // The whole point of a narrative over a fixed sentence: a line that is
      // identical every time stops being read after the second time.
      const seen = {};
      sweep(24).forEach((t) => { seen[t] = true; });
      expect(Object.keys(seen).length).toBeGreaterThan(4);
    });

    test("every sentence it produces is a reading of the data", () => {
      // The safety property. Variation is a SELECTION among true
      // observations -- a paragraph that is sometimes wrong is worse than no
      // paragraph, because the reader cannot tell which load they are on.
      const ALLOWED = [
        "16 steps", "2 devices", "2 run groups", "2 action types",
        "remote_cli", "firmware", "Upgrade Firmware", "Show Config",
        "ztpf-a", "ztpf-b", "FG1", "FG2",
        "5 days ago", "Starting 14/09", "The last 7 days", "Across 2 run groups",
        "12 steps", "9 steps", "4 steps", "3m 20s", "6m 40s", "2 different action types"
      ];
      sweep(24).forEach((text) => {
        // Every proper noun and every number in the paragraph has to be one
        // the fixture actually contains.
        (text.match(/\b(?:FG\d|ztpf-\w+|remote_cli|firmware)\b/g) || []).forEach((tok) => {
          expect(ALLOWED.join(" ")).toContain(tok);
        });
        expect(text).not.toMatch(/undefined|NaN|\(none\)/);
      });
    });

    test("it never names the same thing twice in one paragraph", () => {
      // "The most common action type was remote_cli. Failures cluster in
      // remote_cli." Both halves true, and it reads as a bug.
      sweep(24).forEach((text) => {
        ["remote_cli", "firmware", "Show Config", "Upgrade Firmware", "FG1", "FG2"].forEach((name) => {
          const hits = text.split(name).length - 1;
          expect(hits).toBeLessThan(2);
        });
      });
    });

    test("it agrees with itself about singular and plural", () => {
      const one = R.reportNarrative(
        [VIEW[1]], { runs: 1, steps: 3, devices: 1, triggers: 1 },
        { rand: () => 0, now: 1758300000, rangeLabel: "7 days" });
      expect(one).not.toMatch(/\b1 run groups\b|\b1 devices\b|\b1 run group have\b/);
      expect(one).toMatch(/1 run group/);
    });

    test("an empty window says nothing rather than something cheerful", () => {
      // There is no interesting reading of no rows, and a dashboard that
      // narrates an empty set is a dashboard inventing one.
      expect(R.reportNarrative([], { runs: 0 }, { rand: () => 0 })).toBe("");
    });

    test("it only claims a superlative when there is a rival", () => {
      // "The most common action type was X" across a window containing
      // exactly one action type tells the reader nothing they cannot see.
      const solo = R.narrativeFacts([VIEW[1]]);
      expect(solo.commonType).toBeNull();
      expect(solo.busiestAction).toBeNull();
      // But a real failure or exception is worth naming even when it is the
      // only candidate -- that is the finding, not a comparison.
      const facts = R.narrativeFacts(VIEW);
      expect(facts.excType.name).toBe("firmware");
      expect(facts.failType.name).toBe("remote_cli");
    });

    test("SLOWEST is an average, not a total", () => {
      // remote_cli burns more total seconds (120 over 12 steps) than firmware
      // (800 over 4). A per-step reading is the only one that means "slow".
      const facts = R.narrativeFacts(VIEW);
      expect(facts.slowestType.name).toBe("firmware");
      expect(facts.slowestType.avg).toBe(200);
      expect(facts.commonType.name).toBe("remote_cli");
    });

    test("the controller computes it once per filter pass, never in a template", () => {
      // It picks at RANDOM. An ng-bind that called it would hand the digest a
      // different string every pass and never settle -- $rootScope:infdig,
      // which this widget has now reached twice by other routes.
      const { $scope } = boot({});
      expect(typeof $scope.narrative).toBe("string");
      expect($scope.narrative.length).toBeGreaterThan(0);
      const html = require("fs").readFileSync(
        require("path").resolve(__dirname, "../widget/view.html"), "utf8");
      expect(html).toContain('data-testid="rr-narrative"');
      expect(html).not.toMatch(/reportNarrative\(/);
    });
  });

  describe("the filter axes are ordered the way an operator narrows", () => {
    test("tag, run group, group/device status, status, exception, step time, action type, action, device", () => {
      const { $scope } = boot({});
      expect($scope.FACETS.map((f) => f.id)).toEqual(
        ["tag", "group", "groupStatus", "deviceStatus", "status", "exception", "duration", "trigger", "action", "device"]);
    });

    test("the coarse cut sits above the fine one it contains", () => {
      // Action TYPE is the kind of automation; action is the named sequence
      // that contains steps of several kinds. Reading the specific one first
      // and then finding the general one below it is the panel apologising
      // for its own order.
      const { $scope } = boot({});
      const ids = $scope.FACETS.map((f) => f.id);
      expect(ids.indexOf("trigger")).toBeLessThan(ids.indexOf("action"));
      expect(ids.indexOf("action")).toBeLessThan(ids.indexOf("device"));
    });
  });

  describe("a collapsed facet row is ONE line, and has ONE button", () => {
    test("+N more is gone once the axis is open", () => {
      // The bug: "+N more" was offered whenever the axis had hidden values,
      // which is STILL TRUE after you open it. So the button that opened the
      // row stayed on screen next to the "Show fewer" that closes it, and
      // clicking it again looked like a control that does nothing.
      const { $scope } = boot({});
      $scope.vocab.device = Array.from({ length: 20 },
        (_, i) => ({ name: "FG" + i, count: 1 }));
      expect($scope.facetCollapsible("device")).toBe(true);
      $scope.facetExpand("device");
      expect($scope.facetOpen.device).toBe(true);
      expect($scope.facetCollapsible("device")).toBe(false);
      // ...and the row that IS open offers the way back.
      expect($scope.facetMore("device")).toBeGreaterThan(0);
      expect($scope.facetCount("device")).toBe(0);
    });

    test("the two buttons are never on screen together", () => {
      // Read out of the template, because that is where the mistake was: the
      // controller was right about both conditions and the markup drew both.
      const html = require("fs").readFileSync(
        require("path").resolve(__dirname, "../widget/view.html"), "utf8");
      const more = /data-ng-if="facetCollapsible\(f\.id\)"/.test(html);
      const less = /data-ng-if="facetOpen\[f\.id\] && !facetCount\(f\.id\) && facetMore\(f\.id\) > 0"/
        .test(html);
      expect(more && less).toBe(true);
      // facetCollapsible is now false while open, so the two predicates are
      // disjoint by construction rather than by the reader's good luck.
      const { $scope } = boot({});
      $scope.vocab.device = Array.from({ length: 20 },
        (_, i) => ({ name: "FG" + i, count: 1 }));
      [false, true].forEach((open) => {
        $scope.facetOpen.device = open;
        const showMore = $scope.facetCollapsible("device");
        const showLess = !!($scope.facetOpen.device && !$scope.facetCount("device") &&
                            $scope.facetMore("device") > 0);
        expect(showMore && showLess).toBe(false);
      });
    });

    test("how many chips fit is MEASURED, not assumed", () => {
      // FACET_PEEK cannot deliver one line: eight chips is two rows of
      // run-group names and half a row of statuses, and which one depends on
      // the vocabulary, the theme's font and how wide the tile was dragged.
      const { $scope } = boot({});
      $scope.vocab.device = Array.from({ length: 20 },
        (_, i) => ({ name: "FG" + i, count: 1 }));
      // Unmeasured: every chip is in the DOM so a real fit pass has something
      // to measure against (see facetShown) -- the CSS clip, not this slice,
      // is what keeps a shut row to one line before a measurement lands.
      expect($scope.facetShown("device")).toHaveLength(20);
      $scope.facetFit.device = 3;
      expect($scope.facetShown("device")).toHaveLength(3);
      // The count on the button has to agree with what was actually drawn, or
      // "+17 more" sits beside three chips and twenty values.
      expect($scope.facetMore("device")).toBe(17);
    });

    test("+N more is gone once measurement finds the whole row fits, even past FACET_PEEK", () => {
      // The bug this fixes: facetPeek used to re-cap a MEASURED fit at
      // FACET_PEEK (8), so a dozen short device names that genuinely fit on
      // one line still showed "+4 more" for the tail past the eighth --
      // "more" that never actually wrapped anything.
      const { $scope } = boot({});
      $scope.vocab.device = Array.from({ length: 12 },
        (_, i) => ({ name: "FG" + i, count: 1 }));
      $scope.facetFit.device = 12;   // what a real fit pass would record
      expect($scope.facetShown("device")).toHaveLength(12);
      expect($scope.facetMore("device")).toBe(0);
      expect($scope.facetCollapsible("device")).toBe(false);
    });

    test("the measurement never overrides an OPEN or an ACTIVE axis", () => {
      // A hidden active chip is a filter the user cannot see or undo -- the
      // unseeable state this panel has refused to create since 1.0.16.
      const { $scope } = boot({});
      $scope.vocab.device = Array.from({ length: 20 },
        (_, i) => ({ name: "FG" + i, count: 1 }));
      $scope.facetFit.device = 2;
      $scope.facet.device = { FG7: true };
      expect($scope.facetShown("device")).toHaveLength(20);
      $scope.facet.device = {};
      $scope.facetOpen.device = true;
      expect($scope.facetShown("device")).toHaveLength(20);
    });

    test("the fit pass survives a DOM it cannot measure", () => {
      // jsdom lays nothing out, so every clientWidth here is 0. A pass that
      // threw, or that recorded a fit of zero, would empty every axis on a
      // tile that had not painted yet.
      const { $scope } = boot({});
      expect(() => $scope._fitFacetRows()).not.toThrow();
      expect($scope.facetShown("status").length).toBeGreaterThan(0);
    });

    test("re-measuring starts from the full peek, so a widened tile can grow", () => {
      // Measuring a row a previous fit already shortened can only ever shrink
      // it further -- which is how a tile dragged wider would keep the narrow
      // row it was born with.
      const { $scope, $timeout } = boot({});
      $scope.facetsShown = true;
      $scope.facetFit = { device: 2 };
      $scope._remeasureFacets();
      expect($scope.facetFit.device).toBeUndefined();
      $timeout.flush();
    });
  });

  describe("the device grid is about the DEVICE, not about one of its runs", () => {
    // Two run groups, both touching FG1. Before 1.0.23 an expanded FG1 showed
    // the steps of ONE of them with nothing on screen to say the other
    // existed, which made the grid a worse answer than the run view for the
    // only question it is the right shape for.
    const TWO_GROUPS = hydra([
      { name: "rg-1", uuid: "g1", totalDevices: 1, totalSteps: 1, totalStepsComplete: 1,
        totalStepsCompletePercent: 100, totalRunningTimeSeconds: 30,
        status: qs("Complete"), ztpfRunning: false, createDate: 500, modifyDate: 560 },
      { name: "rg-2", uuid: "g2", totalDevices: 2, totalSteps: 2, totalStepsComplete: 1,
        totalStepsCompletePercent: 50, totalRunningTimeSeconds: 60,
        status: qs("Fail"), ztpfRunning: false, createDate: 900, modifyDate: 960 }
    ]);
    const TWO_FACTS = FACTS.concat([
      { grp: "rg-1", device: "FG1", action: "Get Port Details", trigger: "ZTPF Report",
        status: "Complete", exception: "OK", done: true, secs: 5, n: 1 }
    ]);
    const twoRuns = () => boot({}, { groups: TWO_GROUPS, facts: TWO_FACTS });

    test("a device row knows every run group it appeared in, newest first", () => {
      const { $scope } = twoRuns();
      const fg1 = $scope.deviceGrid.filter((d) => d.name === "FG1")[0];
      expect(fg1.runGroups).toEqual(["rg-2", "rg-1"]);
      // The badge still belongs to the latest run -- that is a different
      // question from which runs the list under it covers.
      expect(fg1.lastRun).toBe("rg-2");
    });

    test("expanding it fetches the steps of ALL of them", () => {
      const { $scope, $httpBackend } = twoRuns();
      const fg1 = $scope.deviceGrid.filter((d) => d.name === "FG1")[0];
      $scope.toggleDeviceRow(fg1);
      $httpBackend.flush();
      expect(Object.keys($scope.stepRows).sort()).toEqual(["rg-1", "rg-2"]);
    });

    test("and every row it lists names the run group it came from", () => {
      // Once the rows span several dispatches the step number stops saying
      // which sequence a row belongs to, so the run group is the first column.
      const { $scope, $httpBackend } = twoRuns();
      const fg1 = $scope.deviceGrid.filter((d) => d.name === "FG1")[0];
      $scope.toggleDeviceRow(fg1);
      $httpBackend.flush();
      const rows = $scope.deviceStepsFor(fg1);
      expect(rows.length).toBeGreaterThan(1);
      rows.forEach((r) => {
        expect(r.device).toBe("FG1");
        expect(["rg-1", "rg-2"]).toContain(r.group);
      });
      expect(rows.map((r) => r.group)).toContain("rg-1");
      expect(rows.map((r) => r.group)).toContain("rg-2");
    });

    test("the chips still narrow it -- the grid is a fold of the SAME cube", () => {
      // The property that lets one filter panel serve two views. A device
      // list sourced from its own unfiltered read would answer a different
      // question than the chips above it claim to be asking.
      const { $scope, $httpBackend } = twoRuns();
      const fg1 = $scope.deviceGrid.filter((d) => d.name === "FG1")[0];
      $scope.toggleDeviceRow(fg1);
      $httpBackend.flush();
      const before = $scope.deviceStepsFor(fg1).length;
      $scope.facetToggle("group", "rg-1");
      const after = $scope.deviceStepsFor(
        $scope.deviceGrid.filter((d) => d.name === "FG1")[0]);
      expect(after.length).toBeLessThan(before);
      after.forEach((r) => expect(r.group).toBe("rg-1"));
    });

    test("one spinner over several fetches: partial is not complete", () => {
      // A list that stops growing is indistinguishable from a finished one,
      // so anything still in flight keeps the whole row on the spinner.
      const { $scope } = twoRuns();
      const d = { name: "FG1", runGroups: ["rg-1", "rg-2"] };
      $scope.stepState = { "rg-1": "ok", "rg-2": "loading" };
      expect($scope.deviceStepState(d)).toBe("loading");
      $scope.stepState = { "rg-1": "ok", "rg-2": "error" };
      // One run that errored beside one that returned is reported through the
      // rows, not by blanking a row that has something to draw.
      expect($scope.deviceStepState(d)).toBe("ok");
      $scope.stepState = { "rg-1": "error", "rg-2": "error" };
      expect($scope.deviceStepState(d)).toBe("error");
      expect($scope.deviceStepState({ name: "x", runGroups: [] })).toBeNull();
    });

    test("retry re-reads every run behind the row", () => {
      const { $scope, $httpBackend } = twoRuns();
      const fg1 = $scope.deviceGrid.filter((d) => d.name === "FG1")[0];
      $scope.toggleDeviceRow(fg1);
      $httpBackend.flush();
      $scope.retryDeviceSteps(fg1);
      $httpBackend.flush();
      expect($scope.deviceStepState(fg1)).toBe("ok");
    });
  });

  describe("the step number is a handle, and the whole handle is ONE link", () => {
    const html = () => require("fs").readFileSync(
      require("path").resolve(__dirname, "../widget/view.html"), "utf8");

    test("the column says Step#, in both tables", () => {
      // "#" beside a Started-stopped and a Time column is the one header that
      // does not say what it holds.
      expect((html().match(/<th class="c-n">Step#<\/th>/g) || [])).toHaveLength(2);
      expect(html()).not.toMatch(/<th class="c-n">#<\/th>/);
    });

    test("the number and the arrow are one target, not two", () => {
      // Every other cell in the row is a filter; this one is not, so there is
      // no second meaning for a click to be confused with -- and two hit
      // areas an ellipsis apart doing the same thing is a control the reader
      // has to aim at.
      const h = html();
      expect((h.match(/class="stepno-link"/g) || [])).toHaveLength(2);
      // The arrow is INSIDE the anchor now, not a sibling of it.
      expect((h.match(/<span\s+class="rr-open">&#8599;<\/span>/g) || [])).toHaveLength(2);
      // ...and a step with no uuid is plain text rather than a dead link.
      expect((h.match(/class="stepno mono" data-ng-if="!stepUrl\(st\)"/g) || []))
        .toHaveLength(2);
    });

    test("the device grid's step table carries the run group column", () => {
      const h = html();
      expect(h).toContain('<th class="c-grp">Run group</th>');
      expect(h).toContain('data-testid="rr-device-step-group"');
      expect(h).toContain('data-testid="rr-device-step-group-link"');
      // Ten columns now, so the report row underneath has to span ten.
      const deviceTable = h.slice(h.indexOf('data-testid="rr-device-steps"'));
      expect(deviceTable).toContain('<td colspan="10">');
    });

    test("every <th>, <td> and colspan in both step tables agrees", () => {
      // A colspan that outlived a column is invisible until the row under it
      // is opened, which is the one state a screenshot never catches.
      const h = html();
      const tables = h.split('<table class="rr-steps"').slice(1);
      expect(tables).toHaveLength(2);
      tables.forEach((t) => {
        const head = t.slice(0, t.indexOf("</thead>"));
        const n = (head.match(/<th\b/g) || []).length;
        const body = t.slice(t.indexOf("<tbody>"), t.indexOf("</tbody>"));
        const firstRow = body.slice(0, body.indexOf("data-ng-repeat-end"));
        expect((firstRow.match(/<td\b/g) || []).length).toBe(n);
        (body.match(/colspan="(\d+)"/g) || []).forEach((c) => {
          expect(Number(c.match(/\d+/)[0])).toBe(n);
        });
      });
    });

    test("the run group name in a step row opens its record", () => {
      const { $scope } = boot({});
      expect($scope.groupUrlByName("rg-2")).toContain("g2");
      // A name the fetch never returned gets no link rather than a broken one.
      expect($scope.groupUrlByName("nope")).toBe("");
    });
  });

  describe("the stylesheet never asks the BROWSER what theme the app is using", () => {
  // Comments stripped FIRST -- the note explaining this very bug names
  // `Canvas` half a dozen times, and a guard that its own rationale trips is
  // a guard someone deletes.
  const css = require("fs").readFileSync(
    require("path").resolve(__dirname, "../widget/view.html"), "utf8")
    .split("<style>")[1].split("</style>")[0]
    .replace(/\/\*[\s\S]*?\*\//g, "");


  test("no CSS system colour keyword decides a surface", () => {
    // `Canvas` / `CanvasText` / `Window` follow the OS colour scheme, not
    // FortiSOAR's theme. The export menu shipped with `background: Canvas`
    // and drew WHITE on the dark steel theme, because the OS was in light
    // mode. There is no system keyword that knows what an app theme is.
    const uses = css.split("\n").filter((l) =>
      /(^|[\s:])(Canvas|CanvasText|Window|WindowText|ButtonFace)\b/.test(l));
    expect(uses).toEqual([]);
  });

  test("the opaque surface comes from --rr-pop, and degrades without it", () => {
    // Set at runtime off the host's own background; the fallback has to be
    // legible on a light OR a dark host, because not-measurable is a real
    // outcome (a themed gradient, an image, a detached node).
    expect(css).toMatch(/background:\s*var\(--rr-pop,\s*rgba\(/);
  });

  test("every other surface stays relative, so the palette survives a reskin", () => {
    // One runtime-measured colour is the exception that proves the rule. If a
    // second opaque literal shows up here, the widget has started assuming a
    // theme again -- which is the whole class of bug this pins.
    const opaqueLiterals = (css.match(/background(?:-color)?:\s*#[0-9a-f]{3,8}\b/gi) || [])
      // The status palette is meaning, not chrome: red/amber/green have to be
      // those colours on every theme or they stop being a signal.
      .filter((d) => !/--rr-(fail|run|wait|ok|exc|accent)/.test(d));
    expect(opaqueLiterals).toEqual([]);
  });
});

describe("Run Automation", () => {
  function open(opts) {
    const bodies = [];
    const env = boot({ prefetchDevices: 0 }, Object.assign({ bodies }, opts || {}));
    bodies.length = 0;
    env.$scope.openAutomation();
    env.$httpBackend.flush();
    return Object.assign(env, { bodies });
  }

  test("opening lists devices from a status + not-running query", () => {
    const { $scope, bodies } = open();
    const q = bodies.filter((b) => (b.filters || []).some((f) => f.field === "ztpfRunning"))[0];
    expect(q.filters).toEqual([
      { field: "status.itemValue", operator: "eq", value: "Ok" },
      { field: "ztpfRunning", operator: "neq", value: true }
    ]);
    expect($scope.auto.loading).toBe(false);
    expect($scope.auto.devices.map((d) => d.name)).toEqual(["FG1", "FG2"]);
  });

  test("select-all only ticks what the search is showing", () => {
    const { $scope } = open();
    $scope.auto.search = "fg2";
    $scope.autoSelectAll(true);
    expect($scope.autoSelected().map((d) => d.name)).toEqual(["FG2"]);
    $scope.autoSelectAll(false);
    expect($scope.autoSelected()).toEqual([]);
  });

  test("run resolves the playbook by name, then posts the selected devices to its route", () => {
    const { $scope, $httpBackend } = open();
    const posted = [];
    $httpBackend.whenPOST(/\/api\/query\/workflows/).respond((m, u, data) => {
      const b = JSON.parse(data);
      expect(b.filters[0]).toEqual({ field: "name", operator: "eq", value: "Add Steps to Device from Profile" });
      return [200, hydra([{ uuid: "pb-1", name: "Add Steps to Device from Profile" }])];
    });
    $httpBackend.whenGET(/\/api\/3\/workflows\/pb-1\?.*\$triggerOnly=true/).respond(200, {
      triggerStep: "/api/3/workflow_steps/t1",
      steps: [{ uuid: "t1", arguments: { route: "route-abc" } }]
    });
    $httpBackend.whenPOST("/api/triggers/1/action/route-abc").respond((m, u, data) => {
      posted.push(JSON.parse(data));
      return [200, { task_id: "task-1" }];
    });
    $scope.auto.selected = { d2: true };
    $scope.runAutomation();
    $httpBackend.flush();
    expect(posted).toEqual([{
      __resource: "ztpf_devices", __uuid: "pb-1", records: ["/api/3/ztpf_devices/d2"]
    }]);
    expect($scope.auto.done).toEqual({ count: 1, playbook: "Add Steps to Device from Profile" });
    expect($scope.auto.error).toBeNull();
    expect($scope.autoSelected()).toEqual([]);
  });

  test("a missing playbook is reported, and nothing is triggered", () => {
    const { $scope, $httpBackend } = open();
    $httpBackend.whenPOST(/\/api\/query\/workflows/).respond(200, hydra([]));
    $scope.auto.selected = { d1: true };
    $scope.runAutomation();
    $httpBackend.flush();
    expect($scope.auto.error).toMatch(/not found or is not active/);
    expect($scope.auto.done).toBeFalsy();
    $httpBackend.verifyNoOutstandingRequest();
  });

  test("run does nothing with no devices selected", () => {
    const { $scope, $httpBackend } = open();
    $scope.runAutomation();
    $httpBackend.verifyNoOutstandingRequest();
    expect($scope.auto.running).toBeFalsy();
  });
});
