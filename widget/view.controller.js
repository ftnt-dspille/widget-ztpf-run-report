/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
"use strict";
// VIEW controller. The harness/SOAR resolves the controller name as
// `<name><numericVersion>DevCtrl` -- ztpRunReport1010DevCtrl for v1.0.0.
// `widget bump` rewrites this suffix on a version change; never hand-edit it.
//
// A fleet-level report over the ZTPf2 modules: every device, what its latest
// run group did, and what failed. The per-run picture lives in
// ztpAutomationGraph; this is the layer above it.
//
// All mapping/aggregation lives in widgetAssets/js/ztpReport.js (window.ztpReport)
// so it can be unit-tested without Angular. This controller only fetches,
// orchestrates, and owns the two exports.
(function () {
  angular
    .module("cybersponse")
    .controller("ztpRunReport1010DevCtrl", ztpRunReport1010DevCtrl);

  ztpRunReport1010DevCtrl.$inject = ["$scope", "config", "$http", "$window", "$timeout", "$q"];

  function ztpRunReport1010DevCtrl($scope, config, $http, $window, $timeout, $q) {
    var R = $window.ztpReport;
    var DEVICE_MODULE = "ztpf_devices";
    var STEP_MODULE = "ztpf_device_automation_steps";
    var GROUP_MODULE = "ztpf_run_groups";

    $scope.config = angular.extend({}, {
      title: "ZTP Run Report",
      scope: "latest",          // latest | all -- which steps count per device
      runGroupLimit: 25,        // rows in the run-group table
      stepPage: 1000,           // step records to pull
      groupPage: 500,
      refreshSecs: 0,           // 0 = manual only
      layout: "answer",         // answer | console | grid -- see LAYOUTS
      showTrend: true,
      showRunGroups: true
    }, config || {});

    // Three ways to read the same fleet, not three widgets. The dashboard pins
    // one via config; the analyst can flip live without opening settings,
    // because which view answers your question depends on the question.
    $scope.LAYOUTS = [
      { id: "answer",  label: "Answer",  hint: "Lead with what needs attention" },
      { id: "console", label: "Console", hint: "Fleet rail + per-device detail" },
      { id: "grid",    label: "Grid",    hint: "One card per device" }
    ];
    $scope.layout = ["answer", "console", "grid"].indexOf($scope.config.layout) >= 0
      ? $scope.config.layout : "answer";
    $scope.setLayout = function (id) {
      $scope.layout = id;
      if (id === "console" && !$scope.selected) selectDefault();
    };
    $scope.isLayout = function (id) { return $scope.layout === id; };

    $scope.loading = true;
    $scope.error = null;
    $scope.truncated = "";
    $scope.generatedAt = null;
    // ALWAYS A DOT. The search box lives inside an `ng-if`, which creates a
    // CHILD scope, and `ng-model` on a bare primitive writes a NEW property on
    // that child -- shadowing this one. The model updated, the controller never
    // saw it, and the table stayed unfiltered. Binding through an object goes
    // via the prototype chain and reaches this scope.
    $scope.filter = { q: "" };
    $scope.verdictFilter = {};       // verdict -> bool, empty object = no filter
    // Bound by ng-repeat, so it must be a STABLE reference -- see view.html.
    $scope.VERDICTS = ["failed", "running", "pending", "healthy"];
    $scope.expanded = {};            // device name -> bool
    $scope.devices = [];
    $scope.groups = [];
    $scope.kpi = null;

    // ---- fetch -----------------------------------------------------------
    // Records are read through POST /api/query/<module> with __selectFields, NOT
    // a plain GET. A step record carries outputJSON, outputHTML, outputText and
    // script blobs, and a device record carries the manager's whole sourceData
    // dump: the unprojected step collection on a modest lab fleet is 14 MB, and
    // parsing that froze the browser tab outright -- no error, just a dead page.
    // The projection below is 4.4 MB for the same 779 records. `$fields` /
    // `$select` on a GET are accepted and silently ignored, so the query
    // endpoint is the only way to ask for less.
    //
    // Relation SUBfields cannot be projected: asking for "ztpfDevices.name"
    // drops the relation entirely rather than narrowing it, so the two relations
    // this widget joins on are requested whole.
    var DEVICE_FIELDS = ["name", "managementIP", "platform", "firmware", "adom",
      "connectionStatus", "configStatus", "ztpfRunning", "ztpfArtifacts",
      "ztpfManagers", "uuid"];
    var GROUP_FIELDS = ["name", "totalDevices", "totalSteps", "totalStepsComplete",
      "totalStepsCompletePercent", "totalRunningTime", "totalRunningTimeSeconds",
      "ztpfRunning", "createDate", "uuid"];

    // Without an explicit $limit the platform serves a default page of 30. The
    // graph widget shipped that bug: a device on its second run returned a
    // fraction of its records and the picture looked complete.
    // The step axis is fetched as an AGGREGATE plus a failures-only slice, not
    // as a page of records. See ztpReport.deviceRowsFromAggregate for why -- in
    // short, a groupby on a relation returns a scalar where __selectFields
    // cannot, and the same fleet costs 1.2 KB instead of 5.7 MB.
    //
    // AGG_LIMIT is the platform's documented ceiling. It is not a nicety: an
    // aggregate response is SILENTLY truncated to $limit rows -- no
    // hydra:totalItems, no flag, nothing to tell a short answer from a complete
    // one ($limit=10 on this fleet returns a well-formed 10 rows summing to 34
    // of 955). The ONLY tell is rows === limit, which is why that check below
    // raises the same "Partial data" banner a short record page does.
    var AGG_LIMIT = 5000;
    var STEP_AGGREGATES = [
      { operator: "groupby", field: "ztpfDevices.name", alias: "device" },
      { operator: "groupby", field: "ztpfRunGroups.name", alias: "grp" },
      { operator: "groupby", field: "queueStatus.itemValue", alias: "status" },
      { operator: "sum", field: "stepTimeSeconds", alias: "secs" },
      { operator: "max", field: "createDate", alias: "newest" },
      { operator: "countdistinct", field: "*", alias: "total" }
    ];
    // Only FAILED steps come back as records -- the one place step detail is
    // read (the callout, the timeline, the CSV, the PDF). 4 of 955 on this fleet.
    var FAIL_FIELDS = ["stepNumber", "name", "triggerKey", "outputStatusMessage",
      "stepStopTimestamp", "modifyDate", "createDate", "uuid",
      "ztpfDevices", "ztpfRunGroups", "ztpfGroup"];

    function fetchAll() {
      var short = [];
      function query(mod, fields, limit, sort) {
        var url = "/api/query/" + mod + "?$limit=" + encodeURIComponent(limit);
        var body = { logic: "AND", filters: [], __selectFields: fields,
                     sort: sort || [] };
        return $http.post(url, body).then(function (resp) {
          var d = (resp && resp.data) || {};
          var members = d["hydra:member"] || (angular.isArray(d) ? d : []);
          var total = d["hydra:totalItems"];
          if (total > members.length) {
            short.push(mod + " (" + members.length + " of " + total + ")");
          }
          return members;
        });
      }
      function aggregate(mod, aggregates, limit) {
        var url = "/api/query/" + mod + "?$limit=" + encodeURIComponent(limit);
        return $http.post(url, { logic: "AND", filters: [], aggregates: aggregates })
          .then(function (resp) {
            var d = (resp && resp.data) || {};
            var rows = d["hydra:member"] || (angular.isArray(d) ? d : []);
            if (rows.length >= limit) {
              short.push(mod + " aggregate (hit the " + limit + "-row ceiling)");
            }
            return rows;
          });
      }
      function failedSteps(limit) {
        var url = "/api/query/" + STEP_MODULE + "?$limit=" + encodeURIComponent(limit);
        var body = {
          logic: "AND",
          filters: [{ field: "queueStatus.itemValue", operator: "eq", value: "Fail" }],
          __selectFields: FAIL_FIELDS, sort: []
        };
        return $http.post(url, body).then(function (resp) {
          var d = (resp && resp.data) || {};
          var members = d["hydra:member"] || (angular.isArray(d) ? d : []);
          var total = d["hydra:totalItems"];
          if (total > members.length) {
            short.push("failed steps (" + members.length + " of " + total + ")");
          }
          return members;
        });
      }
      return $q.all({
        devices: query(DEVICE_MODULE, DEVICE_FIELDS, 500),
        stepAgg: aggregate(STEP_MODULE, STEP_AGGREGATES, AGG_LIMIT),
        failures: failedSteps(Number($scope.config.stepPage) || 1000),
        groups: query(GROUP_MODULE, GROUP_FIELDS, Number($scope.config.groupPage) || 500,
                      [{ field: "createDate", direction: "DESC" }])
      }).then(function (res) {
        res.short = short;
        return res;
      });
    }

    function build(res) {
      var devRows = R.deviceRowsFromAggregate(res.devices, res.stepAgg, res.failures,
                                              { scope: $scope.config.scope });
      // Steps-per-group and the per-group device list come out of the same
      // aggregate; only the failure count needs the detail slice.
      var groupRows = R.runGroupRowsFromAggregate(res.groups, res.stepAgg, res.failures, 0);

      $scope.allDevices = devRows;
      $scope.groups = groupRows.slice(0, Number($scope.config.runGroupLimit) || 25);

      // Everything downstream counts the SCOPED step set -- the steps the device
      // rows actually counted -- not the raw fetch. Feeding the raw fetch to the
      // KPIs while the table counted the latest run made "failed steps" read 2
      // above a table showing one failing device: the extra failure was in a
      // PREVIOUS run that the default scope deliberately excludes. A KPI that
      // disagrees with the table under it is worse than no KPI.
      var scoped = [];
      devRows.forEach(function (r) {
        for (var k in r.counts) {
          for (var i = 0; i < r.counts[k]; i++) scoped.push({ queueStatus: k });
        }
      });
      $scope.kpi = R.kpis(devRows, groupRows, scoped);
      // The donut counts DEVICES, not steps. A step-status mix answers "how
      // busy is the fleet"; the question this report exists for is "how many
      // devices are actually upgraded", and those two disagree badly whenever
      // one failure is spread thin across a lot of completed work.
      $scope.verdictSlices = R.verdictTally(devRows);
      $scope.verdictDonut = R.donut($scope.verdictSlices, { cx: 90, cy: 90, r: 78, inner: 52 });
      // Step mix is kept for the drill-down panel, not the headline.
      $scope.statusSlices = R.statusTally(scoped);
      $scope.statusDonut = R.donut($scope.statusSlices, { cx: 60, cy: 60, r: 52, inner: 34 });
      $scope.headline = R.headline(devRows);
      $scope.trend = R.completionTrend(groupRows, { take: 24 });

      $scope.failures = devRows.reduce(function (a, r) { return a.concat(r.failures); }, [])
        .sort(function (a, b) { return (b.when || 0) - (a.when || 0); });

      $scope.truncated = res.short.length
        ? "Partial data: " + res.short.join(", ") + ". Totals below count only what was returned."
        : "";
      $scope.generatedAt = new Date();
      applyFilter();
      selectDefault();
    }

    function applyFilter() {
      $scope.devices = R.filterDevices($scope.allDevices || [], $scope.filter.q, $scope.verdictFilter);
      $scope.bars = R.deviceBars($scope.devices);
      if ($scope.selectedName) resolveSelected();
    }
    $scope.applyFilter = applyFilter;

    // ---- selection (console layout) ---------------------------------------
    // Selecting by NAME, not by object reference: every rebuild produces new row
    // objects, and a reference-held selection would silently go stale on the
    // first auto-refresh -- the detail pane would keep rendering a device row
    // that no longer exists in the list beside it.
    $scope.selectedName = null;
    $scope.selected = null;
    function resolveSelected() {
      var rows = $scope.allDevices || [];
      $scope.selected = null;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].name === $scope.selectedName) { $scope.selected = rows[i]; break; }
      }
    }
    function selectDefault() {
      var rows = $scope.devices && $scope.devices.length ? $scope.devices : ($scope.allDevices || []);
      if (!rows.length) { $scope.selectedName = null; $scope.selected = null; return; }
      resolveSelected();
      if ($scope.selected) return;
      // Default to whatever the headline is about -- the device that needs
      // attention -- falling back to the first row.
      var focus = $scope.headline && $scope.headline.focus;
      $scope.selectedName = (focus && focus.name) || rows[0].name;
      resolveSelected();
    }
    $scope.selectDevice = function (d) {
      $scope.selectedName = d && d.name;
      resolveSelected();
    };
    $scope.isSelected = function (d) { return !!d && d.name === $scope.selectedName; };
    // Re-filter from a $watch rather than the input's ng-change: ng-change fires
    // only on a real user edit, and the watch also covers the value being set
    // any other way.
    $scope.$watch("filter.q", function (now, before) {
      if (now !== before) applyFilter();
    });

    $scope.load = function () {
      $scope.loading = true;
      $scope.error = null;
      fetchAll().then(function (res) {
        build(res);
        $scope.loading = false;
      }).catch(function (err) {
        $scope.error = describe(err);
        $scope.loading = false;
      });
    };

    function describe(err) {
      if (!err) return "Unknown error.";
      if (err.status) return "HTTP " + err.status + ": " + (err.statusText || "request failed");
      return err.message || String(err);
    }

    // ---- filter chips ----------------------------------------------------
    $scope.toggleVerdict = function (v) {
      $scope.verdictFilter[v] = !$scope.verdictFilter[v];
      if (!$scope.verdictFilter[v]) delete $scope.verdictFilter[v];
      applyFilter();
    };
    $scope.verdictActive = function (v) { return !!$scope.verdictFilter[v]; };
    $scope.anyFilter = function () {
      return !!($scope.filter.q || Object.keys($scope.verdictFilter).length);
    };
    $scope.clearFilters = function () {
      $scope.filter.q = ""; $scope.verdictFilter = {}; applyFilter();
    };
    $scope.toggleExpand = function (name) { $scope.expanded[name] = !$scope.expanded[name]; };
    $scope.expandAll = function () {
      var open = $scope.devices.some(function (d) { return !$scope.expanded[d.name]; });
      $scope.devices.forEach(function (d) { $scope.expanded[d.name] = open; });
    };

    $scope.verdictClass = function (v) { return "verdict-" + (v || "no-data"); };
    $scope.verdictLabel = function (v) { return R.verdictLabel(v); };
    $scope.verdictColor = function (v) { return R.verdictColor(v); };
    $scope.human = function (s) { return R.humanSeconds(s); };
    $scope.stamp = function (secs) {
      return secs ? new Date(secs * 1000).toLocaleString() : "--";
    };

    // ---- CSV export ------------------------------------------------------
    // A Blob + object URL, not a data: URI -- a data: URI carrying a few hundred
    // failure messages blows past what some browsers accept in an href.
    function download(name, text, mime) {
      var blob = new $window.Blob([text], { type: (mime || "text/csv") + ";charset=utf-8;" });
      var url = $window.URL.createObjectURL(blob);
      var a = $window.document.createElement("a");
      a.href = url; a.download = name;
      $window.document.body.appendChild(a);
      a.click();
      $window.document.body.removeChild(a);
      // Revoke on the next tick: revoking synchronously can cancel the download
      // in flight on some browsers.
      $timeout(function () { $window.URL.revokeObjectURL(url); }, 1000);
    }
    $scope._download = download;

    function stampName(kind, ext) {
      var d = $scope.generatedAt || new Date();
      var p = function (n) { return (n < 10 ? "0" : "") + n; };
      return "ztp-" + kind + "-" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
             "-" + p(d.getHours()) + p(d.getMinutes()) + "." + ext;
    }
    $scope.exportDevicesCsv = function () {
      download(stampName("devices", "csv"), R.csvDevices($scope.devices));
    };
    $scope.exportFailuresCsv = function () {
      download(stampName("failures", "csv"), R.csvFailures($scope.devices));
    };
    $scope.exportRunGroupsCsv = function () {
      download(stampName("rungroups", "csv"), R.csvRunGroups($scope.groups));
    };

    // ---- PDF export ------------------------------------------------------
    // Rendered into a NEW WINDOW rather than print()ing this page. Printing in
    // place would carry the whole FortiSOAR shell -- nav, other widgets, the
    // record header -- into the PDF, and a widget cannot suppress chrome it
    // does not own. Building the document gives us exactly the report, on white,
    // with page breaks where they belong.
    $scope.exportPdf = function () {
      var win = $window.open("", "_blank", "width=1100,height=800,menubar=yes");
      if (!win) {
        // Popup blocked. Say so -- a silently dead button is the defect the
        // socreport widget shipped with.
        $scope.error = "The report window was blocked. Allow pop-ups for this " +
                       "site, then click PDF again.";
        return;
      }
      win.document.write(printableHtml());
      win.document.close();
      win.focus();
      // Give the new document a beat to lay out its tables before the print
      // dialog freezes it. onload is unreliable for a document.write'd page.
      $timeout(function () { try { win.print(); } catch (e) { /* user closed it */ } }, 500);
    };

    function esc(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }
    $scope._esc = esc;

    function printableHtml() {
      var k = $scope.kpi || {};
      var when = ($scope.generatedAt || new Date()).toLocaleString();
      var h = [];
      h.push('<!DOCTYPE html><html><head><meta charset="utf-8">');
      h.push("<title>" + esc($scope.config.title) + "</title><style>");
      h.push(PRINT_CSS);
      h.push("</style></head><body>");
      h.push('<div class="hdr"><h1>' + esc($scope.config.title) + "</h1>");
      h.push('<div class="sub">ZTP fleet report &middot; generated ' + esc(when));
      if ($scope.anyFilter()) h.push(" &middot; filtered view");
      h.push("</div></div>");
      if ($scope.truncated) h.push('<div class="warn">' + esc($scope.truncated) + "</div>");

      // KPI strip
      h.push('<div class="kpis">');
      // Device-first, exactly as the screen reads. A printed report that leads
      // with a step-level success rate contradicts the widget it came from --
      // and flatters the fleet, because a failing device still completes most
      // of its steps on the way to failing.
      [["Devices", k.devices], ["Failed", k.devicesFailed],
       ["In progress", k.devicesRunning], ["Queued", k.devicesPending],
       ["Devices upgraded", (k.deviceSuccessRate || 0) + "%"],
       ["Run groups", k.runGroups],
       ["Avg run time", k.avgRuntime || "--"]].forEach(function (p) {
        h.push('<div class="kpi"><div class="n">' + esc(p[1]) + '</div><div class="l">' +
               esc(p[0]) + "</div></div>");
      });
      h.push("</div>");

      // Status mix, redrawn as the same donut the screen shows.
      if ($scope.verdictDonut && $scope.verdictDonut.total) {
        h.push('<div class="panel"><h2>Device outcome</h2><div class="mix">');
        h.push('<svg width="180" height="180" viewBox="0 0 180 180">');
        $scope.verdictDonut.arcs.forEach(function (a) {
          h.push('<path d="' + a.d + '" fill="' + a.color + '"' +
                 (a.full ? ' fill-rule="evenodd"' : "") + "></path>");
        });
        h.push("</svg><ul class=\"legend\">");
        $scope.verdictSlices.forEach(function (s) {
          h.push('<li><span class="sw" style="background:' + s.color + '"></span>' +
                 esc(s.label) + " <b>" + s.value + "</b></li>");
        });
        h.push("</ul></div></div>");
      }

      // Failures first: this is the reason the report gets printed.
      if ($scope.failures && $scope.failures.length) {
        h.push('<div class="panel"><h2>Failures (' + $scope.failures.length + ")</h2>");
        h.push('<table><thead><tr><th>Device</th><th>Run group</th><th>Step</th>' +
               "<th>Name</th><th>Trigger</th><th>Message</th><th>When</th></tr></thead><tbody>");
        $scope.failures.forEach(function (f) {
          h.push("<tr><td>" + esc(f.device) + "</td><td>" + esc(f.group) + "</td><td>" +
                 esc(f.stepNumber) + "</td><td>" + esc(f.name) + "</td><td>" +
                 esc(f.triggerKey) + "</td><td>" + esc(f.message || "--") + "</td><td>" +
                 esc($scope.stamp(f.when)) + "</td></tr>");
        });
        h.push("</tbody></table></div>");
      } else {
        h.push('<div class="panel ok"><h2>No failures</h2>' +
               "<p>Every step in scope reached a non-failed state.</p></div>");
      }

      // Devices
      h.push('<div class="panel"><h2>Devices (' + $scope.devices.length + ")</h2>");
      h.push("<table><thead><tr><th>Device</th><th>Mgmt IP</th><th>Platform</th>" +
             "<th>Firmware</th><th>Run group</th><th>State</th><th>Steps</th>" +
             "<th>OK</th><th>Fail</th><th>Rate</th><th>Time</th></tr></thead><tbody>");
      $scope.devices.forEach(function (r) {
        h.push('<tr class="' + (r.failed ? "bad" : "") + '"><td><b>' + esc(r.name) +
               "</b></td><td>" + esc(r.managementIP) + "</td><td>" + esc(r.platform) +
               "</td><td>" + esc(r.firmware) + "</td><td>" + esc(r.shownGroup) +
               "</td><td>" + esc(r.verdict) + "</td><td>" + r.total + "</td><td>" +
               r.complete + "</td><td>" + r.failed + "</td><td>" + r.successRate +
               "%</td><td>" + esc(R.humanSeconds(r.seconds)) + "</td></tr>");
      });
      h.push("</tbody></table></div>");

      // Run groups
      if ($scope.config.showRunGroups && $scope.groups.length) {
        h.push('<div class="panel"><h2>Recent run groups (' + $scope.groups.length + ")</h2>");
        h.push("<table><thead><tr><th>Run group</th><th>Created</th><th>Devices</th>" +
               "<th>Steps</th><th>Complete</th><th>Failed</th><th>Runtime</th></tr></thead><tbody>");
        $scope.groups.forEach(function (g) {
          h.push('<tr class="' + (g.failed ? "bad" : "") + '"><td>' + esc(g.name) +
                 "</td><td>" + esc($scope.stamp(g.createDate)) + "</td><td>" +
                 g.totalDevices + "</td><td>" + g.totalSteps + "</td><td>" +
                 g.percent + "%</td><td>" + g.failed + "</td><td>" +
                 esc(g.runtime || "--") + "</td></tr>");
        });
        h.push("</tbody></table></div>");
      }

      h.push('<div class="foot">Generated by the ZTP Run Report widget &middot; ' +
             esc(when) + "</div>");
      h.push("</body></html>");
      return h.join("");
    }
    $scope._printableHtml = printableHtml;

    // Light theme only, on purpose: this document exists to become a PDF, and
    // a dark dashboard prints as a wall of toner.
    var PRINT_CSS = [
      "@page{margin:14mm}",
      "body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;",
      "color:#1f2430;background:#fff;margin:0;padding:22px;font-size:12px;line-height:1.5}",
      ".hdr{border-bottom:3px solid #0e7490;padding-bottom:10px;margin-bottom:18px}",
      ".hdr h1{margin:0 0 3px;font-size:20px;color:#0e7490}",
      ".hdr .sub{font-size:11px;color:#6b7280}",
      ".warn{background:#fff7ed;border:1px solid #fdba74;color:#9a3412;padding:8px 12px;",
      "border-radius:4px;margin-bottom:14px;font-size:11px}",
      ".kpis{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:18px}",
      ".kpi{flex:1;min-width:104px;border:1px solid #e5e7eb;border-radius:6px;padding:10px 12px;",
      "background:#f9fafb}",
      ".kpi .n{font-size:22px;font-weight:700;line-height:1}",
      ".kpi .l{font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:#6b7280;margin-top:4px}",
      ".panel{margin-bottom:20px;page-break-inside:avoid}",
      ".panel h2{font-size:13px;margin:0 0 8px;padding-bottom:5px;border-bottom:1px solid #e5e7eb;",
      "color:#374151;text-transform:uppercase;letter-spacing:.05em}",
      ".panel.ok{background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;padding:12px}",
      ".panel.ok h2{border:0;color:#15803d;margin:0}",
      ".panel.ok p{margin:2px 0 0;color:#166534}",
      ".mix{display:flex;align-items:center;gap:24px}",
      ".legend{list-style:none;margin:0;padding:0;columns:2;font-size:11px}",
      ".legend li{margin:3px 0;break-inside:avoid}",
      ".sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px}",
      "table{border-collapse:collapse;width:100%;font-size:11px}",
      "th,td{border:1px solid #e5e7eb;padding:5px 8px;text-align:left;vertical-align:top}",
      "th{background:#f3f4f6;font-weight:600;font-size:10px;text-transform:uppercase;",
      "letter-spacing:.04em;color:#4b5563}",
      "tr:nth-child(even) td{background:#fafafa}",
      "tr.bad td{background:#fef2f2}",
      "tr.bad td:first-child{border-left:3px solid #dc2626}",
      ".foot{margin-top:24px;padding-top:8px;border-top:1px solid #e5e7eb;font-size:10px;",
      "color:#9ca3af;text-align:center}",
      "@media print{body{padding:0}.panel{page-break-inside:avoid}}"
    ].join("");

    // ---- init ------------------------------------------------------------
    var timer = null;
    var secs = Number($scope.config.refreshSecs) || 0;
    if (secs > 0) {
      timer = $window.setInterval(function () {
        $scope.$applyAsync($scope.load);
      }, Math.max(15, secs) * 1000);
    }
    $scope.$on("$destroy", function () { if (timer) $window.clearInterval(timer); });

    $scope.load();
  }
})();
