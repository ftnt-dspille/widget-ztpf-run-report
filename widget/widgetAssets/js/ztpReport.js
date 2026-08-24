/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
"use strict";
// Pure data module for ztpRunReport: no Angular, no DOM, no HTTP. Everything
// here is a function of the three record collections the controller fetches
// (devices, steps, run groups), so the aggregation, the failure roll-up, the
// chart geometry and the CSV can all be exercised headless in jest.
//
// Field names are confirmed against a live 8.0 box carrying the ZTPf2 modules:
//   ztpf_devices             name, managementIP, platform, firmware,
//                            connectionStatus, configStatus, ztpfRunning,
//                            ztpfArtifacts.ztfGroup, ztpfManagers.name
//   ztpf_device_automation_steps
//                            stepNumber, name, triggerKey, queueStatus{itemValue,color},
//                            outputStatusMessage, stepStart/StopTimestamp,
//                            ztpfDevices{name}, ztpfRunGroups{name} | ztpfGroup(string)
//   ztpf_run_groups          name, totalDevices, totalSteps, totalStepsComplete,
//                            totalStepsCompletePercent, totalRunningTime(Seconds),
//                            ztpfRunning, createDate
(function (root) {
  var R = {};

  // ---- status vocabulary -------------------------------------------------
  // The same nine values ztpAutomationGraph draws, and for the same reason: the
  // failure value is "Fail", not "Failed". Testing for the wrong spelling is how
  // that widget once decided no run had ever failed.
  R.STATUS = {
    "New":          { color: "#b6a6b4", order: 0 },
    "Preparing":    { color: "#e91784", order: 1 },
    "Input Needed": { color: "#b1ae06", order: 2 },
    "Ready":        { color: "#0e12f6", order: 3 },
    "Queued":       { color: "#b517ef", order: 4 },
    "Running":      { color: "#07b7f6", order: 5 },
    "Complete":     { color: "#34ca46", order: 6 },
    "Fail":         { color: "#ff0000", order: 7 },
    "Cancelled":    { color: "#808080", order: 8 }
  };
  var PENDING  = { "New": 1, "Preparing": 1, "Input Needed": 1, "Ready": 1, "Queued": 1 };
  var TERMINAL = { "Complete": 1, "Fail": 1, "Cancelled": 1 };
  var UNKNOWN_COLOR = "#9aa0a6";

  /** Unwrap a picklist ({itemValue,color}) or pass a bare string through. */
  function pick(p) {
    if (p == null) return "";
    if (typeof p === "string") return p;
    return p.itemValue || p.value || "";
  }
  R.pick = pick;

  function statusColor(v) {
    var k = R.STATUS[v];
    return (k && k.color) || UNKNOWN_COLOR;
  }
  R.statusColor = statusColor;

  /** A related record can arrive as an object, a one-element array, or null. */
  function relName(rel) {
    if (!rel) return "";
    if (Array.isArray(rel)) return rel.length ? relName(rel[0]) : "";
    return rel.name || "";
  }
  R.relName = relName;

  /** The run group a step belongs to. `ztpfRunGroups` is the real relation but
   *  it comes back null on steps staged outside a dispatched run; those carry a
   *  bare `ztpfGroup` string instead. Reading only the relation silently drops
   *  them from every total. */
  function stepGroup(step) {
    return relName(step && step.ztpfRunGroups) || (step && step.ztpfGroup) || "";
  }
  R.stepGroup = stepGroup;

  function stepDevice(step) { return relName(step && step.ztpfDevices); }
  R.stepDevice = stepDevice;

  function stepStatus(step) { return pick(step && step.queueStatus); }
  R.stepStatus = stepStatus;

  /** Seconds a step took. stepTimeSeconds is frequently null on real records,
   *  so derive from the timestamps when it is and report 0 rather than NaN. */
  function stepSeconds(step) {
    if (!step) return 0;
    var n = Number(step.stepTimeSeconds);
    if (n > 0) return n;
    var a = Number(step.stepStartTimestamp), b = Number(step.stepStopTimestamp);
    if (a > 0 && b > a) return b - a;
    return 0;
  }
  R.stepSeconds = stepSeconds;

  // ---- per-device roll-up ------------------------------------------------
  /** One row per device, with its step tallies and a single verdict.
   *  `steps` may cover many runs per device; `scope` picks which count:
   *    "latest" - only the device's newest run group (what the graph shows)
   *    "all"    - every step record the fetch returned
   *  Latest is the default because "does this device have anything failed"
   *  almost always means "in the run that just happened", not "ever". */
  function deviceRows(devices, steps, opts) {
    opts = opts || {};
    var scope = opts.scope === "all" ? "all" : "latest";
    var byDevice = {};
    (devices || []).forEach(function (d) {
      byDevice[d.name] = {
        name: d.name,
        uuid: d.uuid,
        managementIP: d.managementIP || "",
        platform: d.platform || "",
        firmware: d.firmware || "",
        adom: d.adom || "",
        manager: relName(d.ztpfManagers),
        connectionStatus: d.connectionStatus || "",
        configStatus: d.configStatus || "",
        running: !!d.ztpfRunning,
        latestGroup: (d.ztpfArtifacts && d.ztpfArtifacts.ztfGroup) || "",
        counts: {}, total: 0, complete: 0, failed: 0, pending: 0, running_: 0,
        seconds: 0, failures: [], groups: {}, verdict: "no-data"
      };
    });

    // Newest group per device, derived from the steps themselves. The device
    // record's ztpfArtifacts.ztfGroup is a snapshot that can name a group whose
    // records are not in this fetch, so the steps win when they disagree.
    var newest = {};
    (steps || []).forEach(function (s) {
      var dn = stepDevice(s); if (!dn) return;
      var g = stepGroup(s); if (!g) return;
      var t = Number(s.createDate) || 0;
      if (!newest[dn] || t > newest[dn].t) newest[dn] = { t: t, g: g };
    });

    (steps || []).forEach(function (s) {
      var dn = stepDevice(s); if (!dn) return;
      var row = byDevice[dn];
      // A step can name a device that the device fetch did not return (deleted,
      // or past the page cap). Synthesise a row rather than dropping the step.
      if (!row) {
        row = byDevice[dn] = {
          name: dn, uuid: "", managementIP: "", platform: "", firmware: "",
          adom: "", manager: "", connectionStatus: "", configStatus: "",
          running: false, latestGroup: "", counts: {}, total: 0, complete: 0,
          failed: 0, pending: 0, running_: 0, seconds: 0, failures: [],
          groups: {}, verdict: "no-data", orphan: true
        };
      }
      var g = stepGroup(s);
      row.groups[g] = true;
      if (scope === "latest" && newest[dn] && g !== newest[dn].g) return;

      var st = stepStatus(s) || "Unknown";
      row.counts[st] = (row.counts[st] || 0) + 1;
      row.total += 1;
      row.seconds += stepSeconds(s);
      if (st === "Complete") row.complete += 1;
      else if (st === "Fail") {
        row.failed += 1;
        row.failures.push({
          device: dn, group: g,
          stepNumber: Number(s.stepNumber) || 0,
          name: s.name || "", triggerKey: s.triggerKey || "",
          message: s.outputStatusMessage || "",
          when: Number(s.stepStopTimestamp) || Number(s.modifyDate) || 0,
          uuid: s.uuid || ""
        });
      } else if (st === "Running") row.running_ += 1;
      else if (PENDING[st]) row.pending += 1;
    });

    var rows = Object.keys(byDevice).map(function (k) { return byDevice[k]; });
    rows.forEach(function (r) {
      r.groupCount = Object.keys(r.groups).length;
      r.shownGroup = (newest[r.name] && newest[r.name].g) || r.latestGroup || "";
      r.failures.sort(function (a, b) { return a.stepNumber - b.stepNumber; });
      r.successRate = r.total ? Math.round((r.complete / r.total) * 1000) / 10 : 0;
      r.verdict = deviceVerdict(r);
    });
    // Failures first, then most steps -- the reason someone opens this page is
    // to find what broke, so it must not be below the fold.
    rows.sort(function (a, b) {
      if ((b.failed > 0) !== (a.failed > 0)) return b.failed - a.failed;
      if (b.failed !== a.failed) return b.failed - a.failed;
      return (b.total - a.total) || a.name.localeCompare(b.name);
    });
    return rows;
  }
  R.deviceRows = deviceRows;

  /** One word for a device's state. `failed` outranks everything: a run that
   *  carried on past a broken step and finished still needs attention. */
  function deviceVerdict(r) {
    if (!r.total) return "no-data";
    if (r.failed > 0) return "failed";
    if (r.running_ > 0 || r.running) return "running";
    if (r.pending > 0) return "pending";
    return "healthy";
  }
  R.deviceVerdict = deviceVerdict;

  // ---- run-group roll-up -------------------------------------------------
  /** Run groups joined to the failure counts derived from the step records.
   *  The module's own totalStepsComplete/Percent are trusted for completion,
   *  but it carries NO failure count -- so a group can read 100% complete and
   *  still contain a failed step. That join is the whole point of this table. */
  /** The platform reports `-1` for both runtime fields while a group is still
   *  running -- it is a sentinel, not a duration. It is truthy, so it survives
   *  a `|| ""` fallback and renders as a literal "-1" in the runtime column.
   *  Scrub it here so every consumer (table, CSV, PDF) sees "unknown". */
  function runtimeSeconds(g) {
    var n = Number(g && g.totalRunningTimeSeconds);
    return isFinite(n) && n >= 0 ? n : 0;
  }
  function runtimeText(g) {
    var t = g && g.totalRunningTime;
    if (t === null || t === undefined) return "";
    t = String(t).trim();
    if (!t || t.charAt(0) === "-") return "";
    return t;
  }
  R.runtimeText = runtimeText;
  R.runtimeSeconds = runtimeSeconds;

  function runGroupRows(groups, steps, limit) {
    var failByGroup = {}, stepsByGroup = {}, devsByGroup = {};
    (steps || []).forEach(function (s) {
      var g = stepGroup(s); if (!g) return;
      stepsByGroup[g] = (stepsByGroup[g] || 0) + 1;
      if (stepStatus(s) === "Fail") failByGroup[g] = (failByGroup[g] || 0) + 1;
      var dn = stepDevice(s);
      if (dn) { (devsByGroup[g] = devsByGroup[g] || {})[dn] = true; }
    });
    var rows = (groups || []).map(function (g) {
      var seen = devsByGroup[g.name] ? Object.keys(devsByGroup[g.name]) : [];
      return {
        name: g.name, uuid: g.uuid,
        totalDevices: Number(g.totalDevices) || 0,
        totalSteps: Number(g.totalSteps) || 0,
        stepsSeen: stepsByGroup[g.name] || 0,
        complete: Number(g.totalStepsComplete) || 0,
        percent: Number(g.totalStepsCompletePercent) || 0,
        failed: failByGroup[g.name] || 0,
        runtime: runtimeText(g),
        seconds: runtimeSeconds(g),
        running: !!g.ztpfRunning,
        devices: seen.sort(),
        createDate: Number(g.createDate) || 0
      };
    });
    rows.sort(function (a, b) { return b.createDate - a.createDate; });
    return limit > 0 ? rows.slice(0, limit) : rows;
  }
  R.runGroupRows = runGroupRows;

  // ---- KPIs --------------------------------------------------------------
  function kpis(devRows, groupRows, steps) {
    var failedDevices = devRows.filter(function (r) { return r.failed > 0; });
    var totalSteps = 0, failedSteps = 0, completeSteps = 0;
    (steps || []).forEach(function (s) {
      totalSteps += 1;
      var st = stepStatus(s);
      if (st === "Fail") failedSteps += 1;
      else if (st === "Complete") completeSteps += 1;
    });
    var timed = groupRows.filter(function (g) { return g.seconds > 0; });
    var avg = timed.length
      ? Math.round(timed.reduce(function (a, g) { return a + g.seconds; }, 0) / timed.length)
      : 0;
    return {
      devices: devRows.length,
      devicesFailed: failedDevices.length,
      devicesRunning: devRows.filter(function (r) { return r.verdict === "running"; }).length,
      runGroups: groupRows.length,
      runGroupsFailed: groupRows.filter(function (g) { return g.failed > 0; }).length,
      steps: totalSteps,
      stepsComplete: completeSteps,
      stepsFailed: failedSteps,
      successRate: totalSteps ? Math.round((completeSteps / totalSteps) * 1000) / 10 : 0,
      avgSeconds: avg,
      avgRuntime: humanSeconds(avg)
    };
  }
  R.kpis = kpis;

  function humanSeconds(n) {
    n = Number(n) || 0;
    if (n <= 0) return "--";
    if (n < 60) return n + "s";
    var m = Math.floor(n / 60), s = n % 60;
    if (m < 60) return m + "m" + (s ? " " + s + "s" : "");
    var h = Math.floor(m / 60);
    return h + "h " + (m % 60) + "m";
  }
  R.humanSeconds = humanSeconds;

  // ---- charts (geometry only; the template renders the SVG) --------------
  /** Status tally across the supplied steps, ordered by the picklist's own
   *  order index so the legend reads New -> Cancelled every time. */
  function statusTally(steps) {
    var t = {};
    (steps || []).forEach(function (s) {
      var v = stepStatus(s) || "Unknown";
      t[v] = (t[v] || 0) + 1;
    });
    return Object.keys(t).map(function (k) {
      return { label: k, value: t[k], color: statusColor(k),
               order: (R.STATUS[k] && R.STATUS[k].order != null) ? R.STATUS[k].order : 99 };
    }).sort(function (a, b) { return a.order - b.order; });
  }
  R.statusTally = statusTally;

  /** Donut arcs as SVG path `d` strings. Hand-rolled rather than pulled from a
   *  chart library: FortiSOAR serves widgets under a CSP that blocks CDN
   *  scripts, and a vendored chart bundle would dwarf this whole widget. */
  function donut(slices, opts) {
    opts = opts || {};
    var cx = opts.cx || 90, cy = opts.cy || 90;
    var r = opts.r || 78, inner = opts.inner != null ? opts.inner : 48;
    var total = slices.reduce(function (a, s) { return a + s.value; }, 0);
    if (!total) return { total: 0, arcs: [], cx: cx, cy: cy, r: r, inner: inner };
    var angle = -Math.PI / 2, arcs = [];
    slices.forEach(function (s) {
      var frac = s.value / total;
      // A single slice covering the whole circle cannot be drawn as one arc --
      // start and end land on the same point and the path collapses to nothing.
      // One full-circle status is the COMMON case here (everything Complete),
      // so this is the branch that matters, not an edge case.
      if (frac >= 0.999999) {
        arcs.push({ label: s.label, value: s.value, color: s.color, percent: 100,
                    full: true, d: fullRing(cx, cy, r, inner) });
        angle += Math.PI * 2;
        return;
      }
      var a0 = angle, a1 = angle + frac * Math.PI * 2;
      arcs.push({
        label: s.label, value: s.value, color: s.color,
        percent: Math.round(frac * 1000) / 10, full: false,
        d: ringSegment(cx, cy, r, inner, a0, a1)
      });
      angle = a1;
    });
    return { total: total, arcs: arcs, cx: cx, cy: cy, r: r, inner: inner };
  }
  R.donut = donut;

  function ptOn(cx, cy, r, a) {
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  }
  function ringSegment(cx, cy, r, inner, a0, a1) {
    var large = (a1 - a0) > Math.PI ? 1 : 0;
    var o0 = ptOn(cx, cy, r, a0), o1 = ptOn(cx, cy, r, a1);
    var i1 = ptOn(cx, cy, inner, a1), i0 = ptOn(cx, cy, inner, a0);
    return "M" + f(o0) + " A" + r + "," + r + " 0 " + large + ",1 " + f(o1) +
           " L" + f(i1) + " A" + inner + "," + inner + " 0 " + large + ",0 " + f(i0) + " Z";
  }
  function fullRing(cx, cy, r, inner) {
    // Two half-arcs out and two back: the only way to close a complete annulus
    // in one path.
    return "M" + (cx - r) + "," + cy +
           " A" + r + "," + r + " 0 1,1 " + (cx + r) + "," + cy +
           " A" + r + "," + r + " 0 1,1 " + (cx - r) + "," + cy + " Z" +
           " M" + (cx - inner) + "," + cy +
           " A" + inner + "," + inner + " 0 1,0 " + (cx + inner) + "," + cy +
           " A" + inner + "," + inner + " 0 1,0 " + (cx - inner) + "," + cy + " Z";
  }
  function f(p) { return (Math.round(p[0] * 100) / 100) + "," + (Math.round(p[1] * 100) / 100); }

  /** Per-device stacked bar: complete / running / pending / failed, as
   *  percentages so devices with different step counts stay comparable. */
  function deviceBars(devRows) {
    return devRows.map(function (r) {
      var t = r.total || 1;
      return {
        name: r.name, total: r.total, failed: r.failed, verdict: r.verdict,
        segments: [
          { key: "complete", value: r.complete,  pct: r.complete / t * 100,  color: statusColor("Complete") },
          { key: "running",  value: r.running_,  pct: r.running_ / t * 100,  color: statusColor("Running") },
          { key: "pending",  value: r.pending,   pct: r.pending / t * 100,   color: statusColor("Queued") },
          { key: "failed",   value: r.failed,    pct: r.failed / t * 100,    color: statusColor("Fail") }
        ].filter(function (s) { return s.value > 0; })
      };
    });
  }
  R.deviceBars = deviceBars;

  /** Completion percentage over the most recent run groups, oldest to newest,
   *  as a sparkline polyline plus the points for hover targets. */
  function completionTrend(groupRows, opts) {
    opts = opts || {};
    var w = opts.width || 520, h = opts.height || 90, pad = 6, take = opts.take || 24;
    var rows = groupRows.slice(0, take).slice().reverse();
    if (!rows.length) return { points: [], line: "", area: "", width: w, height: h };
    var n = rows.length;
    var pts = rows.map(function (g, i) {
      var x = n === 1 ? w / 2 : pad + (i * (w - pad * 2)) / (n - 1);
      var y = h - pad - (Math.max(0, Math.min(100, g.percent)) / 100) * (h - pad * 2);
      return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10,
               name: g.name, percent: g.percent, failed: g.failed };
    });
    var line = pts.map(function (p) { return p.x + "," + p.y; }).join(" ");
    var area = "M" + pts[0].x + "," + (h - pad) + " L" + line.split(" ").join(" L") +
               " L" + pts[pts.length - 1].x + "," + (h - pad) + " Z";
    return { points: pts, line: line, area: area, width: w, height: h };
  }
  R.completionTrend = completionTrend;

  // ---- filtering ---------------------------------------------------------
  /** Free-text + verdict filter over device rows. The search matches anything
   *  a reader can see on the row, including the text of its failures, so
   *  typing a step name finds the devices it broke on. */
  function filterDevices(rows, query, verdicts) {
    var q = (query || "").trim().toLowerCase();
    var want = verdicts && Object.keys(verdicts).filter(function (k) { return verdicts[k]; });
    return rows.filter(function (r) {
      if (want && want.length && want.indexOf(r.verdict) === -1) return false;
      if (!q) return true;
      var hay = [r.name, r.managementIP, r.platform, r.firmware, r.adom, r.manager,
                 r.connectionStatus, r.shownGroup, r.verdict]
        .concat(r.failures.map(function (x) { return x.name + " " + x.message + " " + x.triggerKey; }))
        .join(" ").toLowerCase();
      return hay.indexOf(q) !== -1;
    });
  }
  R.filterDevices = filterDevices;

  // ---- CSV ---------------------------------------------------------------
  /** RFC4180 quoting. A step's outputStatusMessage routinely contains commas
   *  and newlines, and a naive join turns one failure into three broken rows. */
  function csvCell(v) {
    if (v == null) return "";
    var s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  R.csvCell = csvCell;

  function toCsv(headers, rows) {
    var out = [headers.map(csvCell).join(",")];
    rows.forEach(function (r) { out.push(r.map(csvCell).join(",")); });
    // CRLF: Excel on Windows treats a bare LF file as one long line.
    return out.join("\r\n") + "\r\n";
  }
  R.toCsv = toCsv;

  R.csvDevices = function (rows) {
    return toCsv(
      ["Device", "Management IP", "Platform", "Firmware", "ADOM", "Manager",
       "Connection", "Config", "Run group", "Verdict", "Steps", "Complete",
       "Failed", "Pending", "Running", "Success rate %", "Duration"],
      rows.map(function (r) {
        return [r.name, r.managementIP, r.platform, r.firmware, r.adom, r.manager,
                r.connectionStatus, r.configStatus, r.shownGroup, r.verdict,
                r.total, r.complete, r.failed, r.pending, r.running_,
                r.successRate, humanSeconds(r.seconds)];
      }));
  };

  R.csvFailures = function (rows) {
    var fails = [];
    rows.forEach(function (r) { fails = fails.concat(r.failures); });
    return toCsv(
      ["Device", "Run group", "Step #", "Step name", "Trigger", "Message", "When"],
      fails.map(function (f) {
        return [f.device, f.group, f.stepNumber, f.name, f.triggerKey, f.message,
                f.when ? new Date(f.when * 1000).toISOString() : ""];
      }));
  };

  R.csvRunGroups = function (rows) {
    return toCsv(
      ["Run group", "Created", "Devices", "Steps", "Complete", "Complete %",
       "Failed", "Runtime", "Running", "Device names"],
      rows.map(function (g) {
        return [g.name, g.createDate ? new Date(g.createDate * 1000).toISOString() : "",
                g.totalDevices, g.totalSteps, g.complete, g.percent, g.failed,
                g.runtime, g.running ? "yes" : "no", g.devices.join(" ")];
      }));
  };

  if (typeof module !== "undefined" && module.exports) module.exports = R;
  root.ztpReport = R;
})(typeof window !== "undefined" ? window : globalThis);
