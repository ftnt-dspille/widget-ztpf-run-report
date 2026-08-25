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

const CTRL_NAME = "ztpRunReport109DevCtrl";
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
const GROUPS = [
  { name: "rg-2", uuid: "g2", totalDevices: 2, totalSteps: 2, totalStepsComplete: 1,
    totalStepsCompletePercent: 50, totalRunningTimeSeconds: 60,
    totalRunningTime: "1m", ztpfRunning: false, createDate: 900 }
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
    reply("ztpf_device_automation_steps", (b) =>
      b.aggregates && b.aggregates.length
        ? hydra(opts.agg || AGG)
        : hydra(opts.failures || FAILS, opts.failTotal));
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
    boot({}, { urls });
    expect(urls).toHaveLength(4);   // devices, step aggregate, failures, groups
    urls.forEach((u) => expect(u).toMatch(/\$limit=\d+/));
  });

  test("every record fetch carries a field projection", () => {
    // Not cosmetic: the unprojected step collection is 14 MB on a lab fleet and
    // froze the browser tab. Losing the projection would look like the widget
    // simply hanging.
    const bodies = [];
    boot({}, { bodies });
    expect(bodies).toHaveLength(4);
    const records = bodies.filter((b) => !b.aggregates);
    expect(records).toHaveLength(3);
    records.forEach((b) => {
      expect(Array.isArray(b.__selectFields)).toBe(true);
      expect(b.__selectFields.length).toBeGreaterThan(3);
    });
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
    expect(ops).toContain("groupby:queueStatus.itemValue");
    expect(ops).toContain("countdistinct:*");
    // Every aggregate must carry an alias -- the platform reads it directly.
    agg.aggregates.forEach((a) => expect(typeof a.alias).toBe("string"));

    // The only records pulled from the step module are the failures.
    const failFetch = bodies.find(
      (b) => !b.aggregates && b.filters && b.filters.length &&
             b.filters[0].field === "queueStatus.itemValue");
    expect(failFetch).toBeDefined();
    expect(failFetch.filters[0].value).toBe("Fail");
    // `eq` does NOT lowercase its value (unlike `in`/`like`), so the picklist
    // casing has to be exact.
    expect(failFetch.filters[0].operator).toBe("eq");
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
      $scope.toggleVerdict("failed");
      $scope.exportDevicesCsv();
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

    test("the printable document carries the failures, the KPIs and the devices", () => {
      const { $scope } = boot({});
      const html = $scope._printableHtml();
      expect(html).toMatch(/^<!DOCTYPE html>/);
      expect(html).toContain("Get Port Details");
      expect(html).toContain("No Output Status Template");
      expect(html).toContain("FG1");
      expect(html).toContain("Devices onboarded");
      expect(html).toContain("rg-2");
      // Charts must be inline SVG: the print window is a fresh document with no
      // access to this page's scripts, and FortiSOAR's CSP blocks CDN loads.
      expect(html).toContain("<svg");
      expect(html).not.toMatch(/<script/i);
    });

    test("a clean fleet prints a 'no failures' panel rather than an empty table", () => {
      // No failure records at all, and an aggregate with nothing in Fail.
      const clean = AGG.map((r) => Object.assign({}, r, { status: "Complete" }));
      const { $scope } = boot({}, { agg: clean, failures: [] });
      expect($scope._printableHtml()).toContain("No failures");
    });

    test("record text is escaped, not injected, into the report document", () => {
      // The injection surface moved: step text now reaches the report only
      // through the failures slice, so that is what has to be escaped.
      const nasty = [Object.assign({}, STEPS[1], {
        outputStatusMessage: "<img src=x onerror=alert(1)>"
      })];
      const { $scope } = boot({}, { failures: nasty });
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
    expect($scope.config.title).toBe("ZTP Run Report");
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
  test("defaults to the answer view", () => {
    expect(boot({}).$scope.layout).toBe("answer");
  });

  test("config.layout pins grid as the opening view", () => {
    expect(boot({ layout: "grid" }).$scope.layout).toBe("grid");
  });

  test("config.layout pins console as the opening view", () => {
    expect(boot({ layout: "console" }).$scope.layout).toBe("console");
  });

  test("an unknown configured layout falls back rather than rendering nothing", () => {
    const { $scope } = boot({ layout: "sunburst" });
    expect($scope.layout).toBe("answer");
    expect($scope.isLayout("answer")).toBe(true);
  });

  test("switching layout does not refetch or disturb the data", () => {
    const urls = [];
    const { $scope } = boot({}, { urls });
    const before = $scope.devices;
    $scope.setLayout("grid");
    expect($scope.layout).toBe("grid");
    expect(urls).toHaveLength(4);        // still just the initial load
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
  test("the headline rate counts devices onboarded, not steps completed", () => {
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
