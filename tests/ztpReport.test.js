"use strict";
// Unit tests for the pure aggregation module. No Angular, no DOM.
// Fixtures mirror the shapes captured from a live 8.0 box carrying ZTPf2:
// queueStatus is a picklist object, ztpfDevices/ztpfRunGroups are related
// records, and ztpfRunGroups is null on steps staged outside a dispatched run.

const R = require("../widget/widgetAssets/js/ztpReport.js");

const qs = (v) => ({ itemValue: v, color: R.STATUS[v] && R.STATUS[v].color });

function step(o) {
  return Object.assign({
    stepNumber: 1, name: "Step", triggerKey: "FortiManager Proxy API",
    queueStatus: qs("Complete"), outputStatusMessage: null,
    stepStartTimestamp: 1000, stepStopTimestamp: 1010, createDate: 1000,
    ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "rg-2" }, uuid: "u1"
  }, o);
}

const DEVICES = [
  { name: "FG1", uuid: "d1", managementIP: "198.51.100.1", platform: "FortiGate-VM64",
    firmware: "7.6.7", adom: "root", connectionStatus: "up", configStatus: "insync",
    ztpfRunning: false, ztpfArtifacts: { ztfGroup: "rg-2" },
    ztpfManagers: { name: "FMG-A" } },
  { name: "FG2", uuid: "d2", managementIP: "198.51.100.2", platform: "FortiGate-VM64",
    firmware: "7.6.7", ztpfRunning: false, ztpfArtifacts: { ztfGroup: "rg-2" } }
];

describe("status vocabulary", () => {
  test("the failure value is Fail, not Failed", () => {
    // ztpAutomationGraph once tested for "Failed" and therefore believed no run
    // had ever failed. Pin the spelling.
    expect(R.STATUS.Fail).toBeDefined();
    expect(R.STATUS.Failed).toBeUndefined();
    expect(R.statusColor("Fail")).toBe("#ff0000");
  });

  test("an unknown status gets a neutral color, not a crash", () => {
    expect(R.statusColor("Bogus")).toBe("#9aa0a6");
  });

  test("picklist objects and bare strings both unwrap", () => {
    expect(R.pick(qs("Running"))).toBe("Running");
    expect(R.pick("Running")).toBe("Running");
    expect(R.pick(null)).toBe("");
  });
});

describe("relation reading", () => {
  test("a related record may be an object, a one-element array, or null", () => {
    expect(R.relName({ name: "FG1" })).toBe("FG1");
    expect(R.relName([{ name: "FG1" }])).toBe("FG1");
    expect(R.relName(null)).toBe("");
  });

  test("a step with a null ztpfRunGroups falls back to the ztpfGroup string", () => {
    // Live box: steps staged for an undispatched run carry no run-group
    // relation. Reading only the relation drops them from every total.
    const s = step({ ztpfRunGroups: null, ztpfGroup: "add-123-119" });
    expect(R.stepGroup(s)).toBe("add-123-119");
  });

  test("stepSeconds derives from timestamps when stepTimeSeconds is null", () => {
    expect(R.stepSeconds(step({ stepTimeSeconds: null }))).toBe(10);
    expect(R.stepSeconds(step({ stepTimeSeconds: 42 }))).toBe(42);
    expect(R.stepSeconds(step({ stepStartTimestamp: 0, stepStopTimestamp: 0 }))).toBe(0);
  });
});

describe("deviceRows", () => {
  const steps = [
    // FG1 older run -- one failure. Must NOT count under the default scope.
    step({ ztpfRunGroups: { name: "rg-1" }, createDate: 100, stepNumber: 2,
           queueStatus: qs("Fail"), name: "Upgrade Firmware" }),
    step({ ztpfRunGroups: { name: "rg-1" }, createDate: 100 }),
    // FG1 latest run -- clean.
    step({ ztpfRunGroups: { name: "rg-2" }, createDate: 900 }),
    step({ ztpfRunGroups: { name: "rg-2" }, createDate: 900, stepNumber: 2 }),
    // FG2 latest run -- a live failure.
    step({ ztpfDevices: { name: "FG2" }, createDate: 900, stepNumber: 5,
           queueStatus: qs("Fail"), name: "Get Port Details",
           outputStatusMessage: "No Output Status Template" })
  ];

  test("default scope counts only each device's newest run group", () => {
    const rows = R.deviceRows(DEVICES, steps);
    const fg1 = rows.find((r) => r.name === "FG1");
    expect(fg1.total).toBe(2);
    expect(fg1.failed).toBe(0);
    expect(fg1.verdict).toBe("healthy");
    expect(fg1.groupCount).toBe(2); // it has history, it just is not counted
  });

  test("scope=all counts the whole fetched history", () => {
    const rows = R.deviceRows(DEVICES, steps, { scope: "all" });
    const fg1 = rows.find((r) => r.name === "FG1");
    expect(fg1.total).toBe(4);
    expect(fg1.failed).toBe(1);
    expect(fg1.verdict).toBe("failed");
  });

  test("a failed device sorts above a healthy one", () => {
    const rows = R.deviceRows(DEVICES, steps);
    expect(rows[0].name).toBe("FG2");
    expect(rows[0].failed).toBe(1);
  });

  test("failure detail carries the platform's own message", () => {
    const rows = R.deviceRows(DEVICES, steps);
    const f = rows.find((r) => r.name === "FG2").failures[0];
    expect(f.stepNumber).toBe(5);
    expect(f.name).toBe("Get Port Details");
    expect(f.message).toBe("No Output Status Template");
    expect(f.group).toBe("rg-2");
  });

  test("a step naming a device the device fetch did not return still counts", () => {
    // Deleted, or past the page cap. Dropping it would understate failures.
    const rows = R.deviceRows(DEVICES, steps.concat([
      step({ ztpfDevices: { name: "GHOST" }, queueStatus: qs("Fail"), createDate: 5 })
    ]));
    const ghost = rows.find((r) => r.name === "GHOST");
    expect(ghost).toBeDefined();
    expect(ghost.orphan).toBe(true);
    expect(ghost.failed).toBe(1);
  });

  test("a device with no steps reads no-data, not healthy", () => {
    const rows = R.deviceRows(DEVICES, []);
    expect(rows.every((r) => r.verdict === "no-data")).toBe(true);
  });

  test("failed outranks running: a run that carried on still needs attention", () => {
    const rows = R.deviceRows([DEVICES[0]], [
      step({ queueStatus: qs("Fail") }),
      step({ queueStatus: qs("Running"), stepNumber: 2 })
    ]);
    expect(rows[0].verdict).toBe("failed");
  });
});

describe("runGroupRows", () => {
  const groups = [
    { name: "rg-1", uuid: "g1", totalDevices: 2, totalSteps: 22,
      totalStepsComplete: 22, totalStepsCompletePercent: 100,
      totalRunningTimeSeconds: 708, totalRunningTime: "11m",
      ztpfRunning: false, createDate: 100 },
    { name: "rg-2", uuid: "g2", totalDevices: 1, totalSteps: 22,
      totalStepsComplete: 11, totalStepsCompletePercent: 50,
      totalRunningTimeSeconds: 0, ztpfRunning: true, createDate: 900 }
  ];

  test("a 100%-complete group can still carry a failure", () => {
    // The module has no failure counter of its own; this join is the point of
    // the table. A group reading 100% complete with a failed step inside is a
    // real live shape, not a contrived one.
    const rows = R.runGroupRows(groups, [
      step({ ztpfRunGroups: { name: "rg-1" }, queueStatus: qs("Fail") })
    ]);
    const rg1 = rows.find((r) => r.name === "rg-1");
    expect(rg1.percent).toBe(100);
    expect(rg1.failed).toBe(1);
  });

  test("newest first", () => {
    expect(R.runGroupRows(groups, []).map((r) => r.name)).toEqual(["rg-2", "rg-1"]);
  });

  test("devices are collected from the step records", () => {
    const rows = R.runGroupRows(groups, [
      step({ ztpfRunGroups: { name: "rg-1" }, ztpfDevices: { name: "FG2" } }),
      step({ ztpfRunGroups: { name: "rg-1" }, ztpfDevices: { name: "FG1" } })
    ]);
    expect(rows.find((r) => r.name === "rg-1").devices).toEqual(["FG1", "FG2"]);
  });
});

describe("kpis", () => {
  test("counts devices with failures, not failures", () => {
    const steps = [
      step({ queueStatus: qs("Fail") }),
      step({ queueStatus: qs("Fail"), stepNumber: 2 }),
      step({ ztpfDevices: { name: "FG2" } })
    ];
    const rows = R.deviceRows(DEVICES, steps);
    const k = R.kpis(rows, [], steps);
    expect(k.stepsFailed).toBe(2);
    expect(k.devicesFailed).toBe(1);
    expect(k.devices).toBe(2);
  });

  test("success rate is a percentage of all steps", () => {
    const steps = [step({}), step({ stepNumber: 2, queueStatus: qs("Fail") })];
    expect(R.kpis(R.deviceRows(DEVICES, steps), [], steps).successRate).toBe(50);
  });

  test("average runtime ignores groups that never ran", () => {
    const k = R.kpis([], [{ seconds: 600, percent: 100 }, { seconds: 0 }], []);
    expect(k.avgSeconds).toBe(600);
    expect(k.avgRuntime).toBe("10m");
  });

  test("empty input does not divide by zero", () => {
    const k = R.kpis([], [], []);
    expect(k.successRate).toBe(0);
    expect(k.avgRuntime).toBe("--");
  });
});

describe("humanSeconds", () => {
  test.each([[0, "--"], [45, "45s"], [708, "11m 48s"], [600, "10m"], [7200, "2h 0m"]])(
    "%i -> %s", (n, want) => expect(R.humanSeconds(n)).toBe(want));
});

describe("donut geometry", () => {
  test("a single status covering everything draws a full ring, not nothing", () => {
    // The common case on a healthy fleet: every step Complete. Drawn as one arc
    // the path collapses (start and end are the same point) and the chart is blank.
    const d = R.donut([{ label: "Complete", value: 723, color: "#34ca46" }]);
    expect(d.arcs).toHaveLength(1);
    expect(d.arcs[0].full).toBe(true);
    expect(d.arcs[0].d.length).toBeGreaterThan(40);
    expect(d.arcs[0].percent).toBe(100);
  });

  test("multiple slices produce arc paths that sum to the whole", () => {
    const d = R.donut([
      { label: "Complete", value: 3, color: "#0f0" },
      { label: "Fail", value: 1, color: "#f00" }
    ]);
    expect(d.total).toBe(4);
    expect(d.arcs.map((a) => a.percent)).toEqual([75, 25]);
    d.arcs.forEach((a) => {
      expect(a.full).toBe(false);
      expect(a.d).toMatch(/^M[\d.,-]+ A/);
      expect(a.d).not.toMatch(/NaN/);
    });
  });

  test("no data yields no arcs rather than a broken path", () => {
    expect(R.donut([]).arcs).toEqual([]);
    expect(R.donut([{ label: "x", value: 0, color: "#000" }]).total).toBe(0);
  });
});

describe("statusTally", () => {
  test("orders by the picklist order index, not by count", () => {
    const t = R.statusTally([
      step({ queueStatus: qs("Complete") }), step({ queueStatus: qs("Complete") }),
      step({ queueStatus: qs("Running") }), step({ queueStatus: qs("New") })
    ]);
    expect(t.map((x) => x.label)).toEqual(["New", "Running", "Complete"]);
    expect(t.find((x) => x.label === "Complete").value).toBe(2);
  });
});

describe("completionTrend", () => {
  test("oldest to newest, left to right", () => {
    const t = R.completionTrend([
      { name: "new", percent: 100, failed: 0, createDate: 900 },
      { name: "old", percent: 50, failed: 1, createDate: 100 }
    ]);
    expect(t.points.map((p) => p.name)).toEqual(["old", "new"]);
    expect(t.points[0].x).toBeLessThan(t.points[1].x);
    // 100% must sit above 50% -- SVG y grows downward.
    expect(t.points[1].y).toBeLessThan(t.points[0].y);
  });

  test("a single group is centred rather than dividing by zero", () => {
    const t = R.completionTrend([{ name: "one", percent: 100 }]);
    expect(t.points).toHaveLength(1);
    expect(Number.isFinite(t.points[0].x)).toBe(true);
  });

  test("no groups yields an empty line, not a malformed path", () => {
    expect(R.completionTrend([]).points).toEqual([]);
    expect(R.completionTrend([]).line).toBe("");
  });
});

describe("filterDevices", () => {
  const rows = R.deviceRows(DEVICES, [
    step({ queueStatus: qs("Fail"), name: "Upgrade Firmware 7.6.7",
           outputStatusMessage: "No Output Status Template" }),
    step({ ztpfDevices: { name: "FG2" } })
  ]);

  test("search matches the text of a failure, not just the device row", () => {
    // Typing a step name should find the devices it broke on.
    expect(R.filterDevices(rows, "upgrade firmware").map((r) => r.name)).toEqual(["FG1"]);
    expect(R.filterDevices(rows, "no output status").map((r) => r.name)).toEqual(["FG1"]);
  });

  test("search matches management IP", () => {
    expect(R.filterDevices(rows, "198.51.100.2").map((r) => r.name)).toEqual(["FG2"]);
  });

  test("verdict chips filter, and an empty chip set means no filter", () => {
    expect(R.filterDevices(rows, "", { failed: true }).map((r) => r.name)).toEqual(["FG1"]);
    expect(R.filterDevices(rows, "", {})).toHaveLength(2);
    expect(R.filterDevices(rows, "", { failed: false })).toHaveLength(2);
  });

  test("search and chips compose", () => {
    expect(R.filterDevices(rows, "FG2", { failed: true })).toHaveLength(0);
  });
});

describe("CSV", () => {
  test("a message containing commas, quotes and newlines stays one row", () => {
    // outputStatusMessage routinely carries all three. A naive join turns one
    // failure into three broken rows.
    const cell = R.csvCell('a,b "quoted"\nnext');
    expect(cell).toBe('"a,b ""quoted""\nnext"');
  });

  test("plain values are not quoted", () => {
    expect(R.csvCell("FG1")).toBe("FG1");
    expect(R.csvCell(null)).toBe("");
    expect(R.csvCell(0)).toBe("0");
  });

  test("rows are CRLF-terminated so Excel does not read one long line", () => {
    const csv = R.toCsv(["a", "b"], [[1, 2]]);
    expect(csv).toBe("a,b\r\n1,2\r\n");
  });

  test("device CSV header matches the row width", () => {
    const rows = R.deviceRows(DEVICES, [step({})]);
    const lines = R.csvDevices(rows).trim().split("\r\n");
    const cols = lines[0].split(",").length;
    lines.slice(1).forEach((l) => {
      // Naive split is safe here: the fixture has no embedded commas.
      expect(l.split(",").length).toBe(cols);
    });
  });

  test("failure CSV flattens every device's failures", () => {
    const rows = R.deviceRows(DEVICES, [
      step({ queueStatus: qs("Fail") }),
      step({ ztpfDevices: { name: "FG2" }, queueStatus: qs("Fail"), stepNumber: 7 })
    ]);
    const csv = R.csvFailures(rows);
    expect(csv).toContain("FG1");
    expect(csv).toContain("FG2");
    expect(csv.trim().split("\r\n")).toHaveLength(3); // header + 2
  });

  test("run-group CSV renders epoch createDate as ISO", () => {
    const csv = R.csvRunGroups(R.runGroupRows(
      [{ name: "rg-1", createDate: 1787603831, totalDevices: 2, totalSteps: 22,
         totalStepsComplete: 22, totalStepsCompletePercent: 100,
         totalRunningTime: "11m", ztpfRunning: false }], []));
    expect(csv).toMatch(/rg-1,20\d\d-\d\d-\d\dT/);
  });
});

describe("running-group runtime sentinel", () => {
  const steps = [];
  it('renders -1 as unknown, not as a duration', () => {
    const [row] = R.runGroupRows(
      [{ name: "g1", totalRunningTime: "-1", totalRunningTimeSeconds: -1, ztpfRunning: true }],
      steps, 0);
    expect(row.runtime).toBe("");
    expect(row.seconds).toBe(0);
    expect(row.running).toBe(true);
  });
  it("keeps a real duration on a finished group", () => {
    const [row] = R.runGroupRows(
      [{ name: "g1", totalRunningTime: "9m 13s", totalRunningTimeSeconds: 553 }], steps, 0);
    expect(row.runtime).toBe("9m 13s");
    expect(row.seconds).toBe(553);
  });
  it("keeps the sentinel out of the CSV", () => {
    const csv = R.csvRunGroups(R.runGroupRows(
      [{ name: "g1", totalRunningTime: "-1", totalRunningTimeSeconds: -1, ztpfRunning: true }],
      steps, 0));
    expect(csv).not.toContain("-1");
  });
});

// ---------------------------------------------------------------------------
// The report's unit of success is the DEVICE, not the step. These pin the
// difference, because the two numbers disagree exactly when it matters most.
// ---------------------------------------------------------------------------
describe("device-centric outcome", () => {
  // Three devices, ten steps each. Two devices failed their LAST step; the
  // other 28 steps completed. Step-level that reads 93% healthy. Device-level
  // it is 33%, and the fleet has onboarded one box out of three.
  function fleet() {
    const devs = ["A", "B", "C"].map((n) => ({ name: n, uuid: "d" + n }));
    const steps = [];
    devs.forEach((d, di) => {
      for (let i = 1; i <= 10; i++) {
        const fails = di < 2 && i === 10;
        steps.push(step({
          ztpfDevices: { name: d.name }, ztpfRunGroups: { name: "rg-1" },
          createDate: 500, stepNumber: i,
          queueStatus: qs(fails ? "Fail" : "Complete"),
          name: fails ? "Upgrade Firmware" : "Step " + i
        }));
      }
    });
    return { devs, steps };
  }

  test("step rate and device rate disagree, and the device rate is the headline", () => {
    const { devs, steps } = fleet();
    const rows = R.deviceRows(devs, steps);
    const scoped = [];
    rows.forEach((r) => {
      for (const k in r.counts) {
        for (let i = 0; i < r.counts[k]; i++) scoped.push({ queueStatus: k });
      }
    });
    const k = R.kpis(rows, [], scoped);
    expect(k.successRate).toBeGreaterThan(90);   // 28/30 steps complete
    expect(k.deviceSuccessRate).toBe(33.3);      // 1/3 devices onboarded
    expect(k.devicesFailed).toBe(2);
    expect(k.devicesHealthy).toBe(1);
  });

  test("verdictTally counts devices and uses the one-meaning palette", () => {
    const { devs, steps } = fleet();
    const slices = R.verdictTally(R.deviceRows(devs, steps));
    expect(slices.reduce((a, s) => a + s.value, 0)).toBe(3);
    const failed = slices.find((s) => s.key === "failed");
    expect(failed.value).toBe(2);
    expect(failed.color).toBe("#f2555a");
    // Queued must NOT be the picklist's magenta -- it is a neutral wait state.
    expect(R.verdictColor("pending")).toBe("#5b6673");
    expect(R.verdictColor("pending")).not.toBe(R.STATUS.Queued.color);
  });

  test("deviceBars segments use the verdict palette, not the raw picklist", () => {
    const { devs, steps } = fleet();
    const bars = R.deviceBars(R.deviceRows(devs, steps));
    const seg = bars[0].segments.find((s) => s.key === "failed");
    expect(seg.color).toBe("#f2555a");
    expect(seg.color).not.toBe(R.STATUS.Fail.color); // was pure #ff0000
  });
});

describe("headline", () => {
  test("a failure outranks everything and names the device and step", () => {
    const rows = R.deviceRows(DEVICES, [
      step({ ztpfDevices: { name: "FG2" }, createDate: 900, stepNumber: 5,
             queueStatus: qs("Fail"), name: "Get Port Details" }),
      step({ createDate: 900 })
    ]);
    const h = R.headline(rows);
    expect(h.level).toBe("failed");
    expect(h.text).toContain("1 of 2");
    expect(h.detail).toContain("FG2");
    expect(h.detail).toContain("step 5");
    expect(h.focus.name).toBe("FG2");
  });

  test("in-progress reads as progress, not as a problem", () => {
    const rows = R.deviceRows(DEVICES, [
      step({ createDate: 900, queueStatus: qs("Running") }),
      step({ ztpfDevices: { name: "FG2" }, createDate: 900 })
    ]);
    const h = R.headline(rows);
    expect(h.level).toBe("running");
    expect(h.focus.name).toBe("FG1");
  });

  test("a clean fleet says so, with no focus device to open", () => {
    const h = R.headline(R.deviceRows(DEVICES, [
      step({ createDate: 900 }),
      step({ ztpfDevices: { name: "FG2" }, createDate: 900 })
    ]));
    expect(h.level).toBe("healthy");
    expect(h.focus).toBe(null);
  });

  test("an empty fleet does not crash or claim success", () => {
    const h = R.headline([]);
    expect(h.level).toBe("none");
    expect(h.focus).toBe(null);
  });
});

describe("ribbon", () => {
  test("short runs render one cell per step, in step order", () => {
    const rows = R.deviceRows([{ name: "FG1", uuid: "d1" }], [
      step({ createDate: 900, stepNumber: 2, queueStatus: qs("Fail") }),
      step({ createDate: 900, stepNumber: 1 }),
      step({ createDate: 900, stepNumber: 3, queueStatus: qs("Running") })
    ]);
    expect(rows[0].ribbon).toEqual([
      R.verdictColor("healthy"), R.verdictColor("failed"), R.verdictColor("running")
    ]);
  });

  test("a long run is bucketed to a fixed width and a lone failure survives it", () => {
    const steps = [];
    for (let i = 1; i <= 200; i++) {
      steps.push(step({ createDate: 900, stepNumber: i,
                        queueStatus: qs(i === 137 ? "Fail" : "Complete") }));
    }
    const ribbon = R.deviceRows([{ name: "FG1", uuid: "d1" }], steps)[0].ribbon;
    expect(ribbon.length).toBe(24);
    // Bucketing must take the WORST status, never an average -- otherwise one
    // failure inside a long successful run disappears from the card.
    expect(ribbon).toContain(R.verdictColor("failed"));
  });

  test("a device with no steps has an empty ribbon rather than undefined", () => {
    expect(R.deviceRows([{ name: "FG9", uuid: "d9" }], [])[0].ribbon).toEqual([]);
  });
});
