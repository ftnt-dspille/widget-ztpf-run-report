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
  // it is 33%, and the fleet has upgraded one box out of three.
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
    expect(k.deviceSuccessRate).toBe(33.3);      // 1/3 devices upgraded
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

// ---------------------------------------------------------------------------
// group -> device -> phase hierarchy
// ---------------------------------------------------------------------------
describe("groupDeviceRows", () => {
  const idx = R.indexDevices([{ name: "FG1", uuid: "d1", managementIP: "10.0.0.1" }]);

  it("reshapes the aggregate cube into per-group, per-device rows", () => {
    const rows = R.groupDeviceRows([
      { device: "FG1", grp: "A", status: "Complete", total: 3, secs: 30 },
      { device: "FG1", grp: "A", status: "Fail", total: 1, secs: 0 },
      { device: "FG2", grp: "A", status: "Complete", total: 4, secs: 40 },
      { device: "FG1", grp: "B", status: "Complete", total: 2, secs: 20 }
    ], [], idx);
    expect(Object.keys(rows).sort()).toEqual(["A", "B"]);
    expect(rows.A).toHaveLength(2);
    const fg1a = rows.A.filter((r) => r.name === "FG1")[0];
    expect(fg1a.total).toBe(4);
    expect(fg1a.complete).toBe(3);
    expect(fg1a.failed).toBe(1);
    expect(fg1a.verdict).toBe("failed");
    // The SAME device in the other run is clean -- the whole point of scoping
    // per group rather than per device.
    expect(rows.B[0].verdict).toBe("healthy");
  });

  it("hangs the device record's identity columns off the aggregate's bare name", () => {
    const rows = R.groupDeviceRows(
      [{ device: "FG1", grp: "A", status: "Complete", total: 1 }], [], idx);
    expect(rows.A[0].uuid).toBe("d1");          // what the deep link needs
    expect(rows.A[0].managementIP).toBe("10.0.0.1");
    expect(rows.A[0].orphan).toBeFalsy();
  });

  it("keeps a device the device fetch never returned, flagged orphan", () => {
    const rows = R.groupDeviceRows(
      [{ device: "GHOST", grp: "A", status: "Complete", total: 1 }], [], idx);
    expect(rows.A[0].orphan).toBe(true);
    expect(rows.A[0].uuid).toBe("");
  });

  it("keys each row by group AND name -- a device is in many runs", () => {
    const rows = R.groupDeviceRows([
      { device: "FG1", grp: "A", status: "Complete", total: 1 },
      { device: "FG1", grp: "B", status: "Complete", total: 1 }
    ], [], idx);
    expect(rows.A[0].key).not.toBe(rows.B[0].key);
  });

  it("attaches a failure to the run it happened in, not the newest one", () => {
    const rows = R.groupDeviceRows([
      { device: "FG1", grp: "A", status: "Fail", total: 1 },
      { device: "FG1", grp: "B", status: "Complete", total: 1 }
    ], [{ stepNumber: 2, name: "Upgrade", outputStatusMessage: "boom",
          ztpfDevices: { name: "FG1" }, ztpfRunGroups: { name: "A" } }], idx);
    expect(rows.A[0].failures).toHaveLength(1);
    expect(rows.B[0].failures).toHaveLength(0);
  });

  it("still lands a failure whose group the (truncatable) aggregate missed", () => {
    const rows = R.groupDeviceRows([], [{
      stepNumber: 1, name: "Provision",
      ztpfDevices: { name: "FG1" }, ztpfGroup: "A"   // bare string, no relation
    }], idx);
    expect(rows.A[0].failures).toHaveLength(1);
  });
});

describe("groupTree / groupVerdict", () => {
  const AGG = [
    { device: "FG1", grp: "A", status: "Complete", total: 2, secs: 20 },
    { device: "FG2", grp: "A", status: "Fail", total: 1, secs: 0 }
  ];
  const GROUPS = [{ name: "A", uuid: "gA", totalDevices: 3, percent: 100,
                    totalStepsCompletePercent: 100, createDate: 100 }];

  it("a run at 100% step completion with a failed device is NOT a success", () => {
    const tree = R.groupTree(R.runGroupRowsFromAggregate(GROUPS, AGG, [], 0), AGG, [], []);
    expect(tree[0].percent).toBe(100);
    expect(tree[0].verdict).toBe("failed");
  });

  it("counts a dispatched device that has not reported a step yet", () => {
    const tree = R.groupTree(R.runGroupRowsFromAggregate(GROUPS, AGG, [], 0), AGG, [], []);
    expect(tree[0].devicesSeen).toBe(2);
    expect(tree[0].deviceTotal).toBe(3);   // the group record's own count wins
  });

  it("groupBar segments cover the devices, and drop the empty states", () => {
    const tree = R.groupTree(R.runGroupRowsFromAggregate(GROUPS, AGG, [], 0), AGG, [], []);
    const bar = R.groupBar(tree[0]);
    expect(bar.map((s) => s.key).sort()).toEqual(["failed", "healthy"]);
    expect(bar.reduce((a, s) => a + s.pct, 0)).toBeCloseTo(100);
  });

  it("verdict precedence: failed > running > pending > healthy", () => {
    expect(R.groupVerdict({ tally: { failed: 1, running: 5, healthy: 9 } })).toBe("failed");
    expect(R.groupVerdict({ tally: { running: 1, pending: 2, healthy: 9 } })).toBe("running");
    expect(R.groupVerdict({ tally: { pending: 1, healthy: 9 } })).toBe("pending");
    expect(R.groupVerdict({ tally: { healthy: 9 } })).toBe("healthy");
    expect(R.groupVerdict({ tally: {} })).toBe("no-data");
    // A group whose own failure count is set still reads failed even before
    // the device tally is in.
    expect(R.groupVerdict({ tally: {}, failed: 2 })).toBe("failed");
  });
});

describe("phaseRows", () => {
  const steps = [
    { stepNumber: 3, name: "Install config", queueStatus: { itemValue: "Queued" }, uuid: "s3" },
    { stepNumber: 1, name: "Provision", queueStatus: { itemValue: "Complete" },
      stepStartTimestamp: 10, stepStopTimestamp: 25, uuid: "s1" },
    { stepNumber: 2, name: "Upgrade", queueStatus: { itemValue: "Fail" },
      outputStatusMessage: "image not found", uuid: "s2" }
  ];

  it("orders by step number and flags pass / fail / running", () => {
    const rows = R.phaseRows(steps);
    expect(rows.map((p) => p.stepNumber)).toEqual([1, 2, 3]);
    expect(rows[0].ok).toBe(true);
    expect(rows[1].bad).toBe(true);
    expect(rows[2].ok).toBe(false);
    expect(rows[2].bad).toBe(false);
  });

  it("catches every shipped spelling of failure, not just one", () => {
    // "Failed" is the spelling that once convinced a sibling widget no run had
    // ever broken, and "Canceled"/"Cancelled" differ across ZTPF boxes. Both
    // now normalize, so neither can go uncounted -- this used to assert that
    // "Failed" was MISSED, which was the bug, not the contract.
    expect(R.phaseRows([{ queueStatus: { itemValue: "Failed" } }])[0].bad).toBe(true);
    expect(R.phaseRows([{ queueStatus: { itemValue: "Fail" } }])[0].bad).toBe(true);
    // and the outcome field still outranks the queue state
    expect(R.phaseRows([{ status: { itemValue: "Complete" },
                          queueStatus: { itemValue: "Fail" } }])[0].bad).toBe(false);
  });

  it("derives a duration when stepTimeSeconds is null, as it usually is", () => {
    expect(R.phaseRows(steps)[0].seconds).toBe(15);
  });

  it("falls back to the @id tail when a record carries no uuid", () => {
    const rows = R.phaseRows([{ stepNumber: 1, "@id": "/api/3/ztpf_device_automation_steps/abc" }]);
    expect(rows[0].uuid).toBe("abc");
  });

  it("never renders a nameless step as blank", () => {
    expect(R.phaseRows([{ stepNumber: 1 }])[0].name).toBe("(unnamed step)");
  });
});

describe("filterGroups", () => {
  const tree = [
    { name: "rg-2", deviceRows: [
      { name: "FG1", verdict: "healthy", failures: [] },
      { name: "FG2", verdict: "failed", failures: [{ name: "Upgrade", message: "image not found", triggerKey: "fmg" }] }
    ] },
    { name: "rg-1", deviceRows: [{ name: "FG3", verdict: "healthy", failures: [] }] }
  ];

  it("passes the tree through untouched when nothing is filtered", () => {
    expect(R.filterGroups(tree, "", {})).toBe(tree);
  });

  it("returns a run carrying only its matching devices", () => {
    const out = R.filterGroups(tree, "FG2", {});
    expect(out).toHaveLength(1);
    expect(out[0].deviceRows.map((r) => r.name)).toEqual(["FG2"]);
    expect(tree[0].deviceRows).toHaveLength(2);   // the source is not mutated
  });

  it("a hit on the run name keeps every device in that run", () => {
    expect(R.filterGroups(tree, "rg-1", {})[0].deviceRows).toHaveLength(1);
    expect(R.filterGroups(tree, "rg-2", {})[0].deviceRows).toHaveLength(2);
  });

  it("searches failure text, so a step name finds the run it broke", () => {
    const out = R.filterGroups(tree, "image not found", {});
    expect(out[0].deviceRows.map((r) => r.name)).toEqual(["FG2"]);
  });

  it("a verdict chip drops runs it empties", () => {
    const out = R.filterGroups(tree, "", { failed: true });
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe("rg-2");
  });

  it("a run name hit still respects an active verdict chip", () => {
    expect(R.filterGroups(tree, "rg-1", { failed: true })).toHaveLength(0);
  });
});

describe("csvGroupDevices", () => {
  it("writes a row per device per run, with the run first", () => {
    const csv = R.csvGroupDevices([{ name: "rg-2", createDate: 0, deviceRows: [
      { name: "FG2", managementIP: "10.0.0.2", verdict: "failed", total: 2,
        complete: 1, failed: 1, pending: 0, running_: 0, successRate: 50, seconds: 5,
        failures: [{ stepNumber: 2, name: "Upgrade", message: "image, not found" }] }
    ] }]);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toMatch(/^Run group,Created,Device/);
    expect(lines[1]).toContain("rg-2");
    // A message with a comma in it must not become two columns.
    expect(lines[1]).toContain('"#2 Upgrade: image, not found"');
    expect(lines).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Run-scoped summary. The bug: the banner and the KPI tiles described the flat
// FLEET (each device once, in its latest run) while the list under them showed
// RUNS (each device once per run it was in). Both were true and they flatly
// contradicted each other on screen -- "0 failed" over a Failed chip that
// filtered the list down to a run with two failed devices.
// ---------------------------------------------------------------------------
describe("headline counts devices that never ran", () => {
  // "complete", not "upgraded". The widget reports on runs that never touch
  // firmware -- pre-checks, config diffs, an HA identity sweep -- and calling
  // a finished run an upgrade is a guess about what the automation did.
  it("does not call a fleet complete when most of it has no steps", () => {
    const rows = [];
    for (let i = 0; i < 8; i++) rows.push({ verdict: "healthy" });
    for (let i = 0; i < 10; i++) rows.push({ verdict: "no-data" });
    const h = R.headline(rows);
    // Was: "All 18 devices complete", directly above a 44.4% success tile.
    expect(h.text).toBe("8 of 18 devices complete");
    expect(h.detail).toMatch(/10 devices have no steps in scope/);
    expect(h.level).not.toBe("healthy");
  });

  it("still says all complete when that is actually true", () => {
    const rows = [{ verdict: "healthy" }, { verdict: "healthy" }];
    expect(R.headline(rows).text).toBe("All 2 devices complete");
    expect(R.headline(rows).level).toBe("healthy");
  });

  it("emits no user-facing text that claims an upgrade happened", () => {
    // A REGRESSION GUARD, not a style rule. Every "upgraded" this module used
    // to emit was a claim about the CONTENT of the automation, inferred from
    // nothing but "the steps finished" -- and it was wrong for every run that
    // was not a firmware push, which is most of them. Asserted over the
    // RENDERED strings rather than the source, because the source is allowed
    // to explain the history that made this test necessary.
    const said = [
      R.headline([{ verdict: "healthy" }]),
      R.headline([{ verdict: "healthy" }, { verdict: "no-data" }]),
      R.headline([{ verdict: "failed", name: "FG1", failures: [] }]),
      R.headline([{ verdict: "running" }, { verdict: "pending" }])
    ].map((h) => h.text + " " + h.detail)
      .concat(Object.keys(R.VERDICT).map((k) => R.VERDICT[k].label))
      .join(" | ");
    expect(said).not.toMatch(/upgrad/i);
  });
});

describe("runKpis / runHeadline", () => {
  const tree = [
    { name: "rg-3", verdict: "failed", seconds: 60, deviceRows: [
      { name: "FG1", verdict: "failed", failures: [{ stepNumber: 3, name: "Upgrade" }] },
      { name: "FG2", verdict: "healthy", failures: [] }
    ] },
    { name: "rg-2", verdict: "healthy", seconds: 40, deviceRows: [
      { name: "FG1", verdict: "healthy", failures: [] }
    ] }
  ];

  it("counts DEVICE RUNS -- the same unit the rows and the chips count", () => {
    const k = R.runKpis(tree, 328);
    expect(k.runs).toBe(2);
    expect(k.runsTotal).toBe(328);      // the box has far more than we show
    expect(k.runsFailed).toBe(1);
    expect(k.deviceRuns).toBe(3);       // FG1 twice, FG2 once
    expect(k.devices).toBe(2);          // two distinct devices
    expect(k.failed).toBe(1);
    expect(k.healthy).toBe(2);
  });

  it("a device that failed in an older run still counts there", () => {
    // This is the disagreement that made the old KPI wrong: the FLEET view
    // reports FG1 as healthy (its latest run is clean) while the RUN view
    // reports a failure in rg-3. Both are correct about different questions;
    // the run-scoped tile has to answer the run question.
    const k = R.runKpis(tree);
    expect(k.failed).toBe(1);
    expect(R.runHeadline(tree, k).text).toBe("1 of 2 runs had a device fail");
  });

  it("names the failing step in the run headline", () => {
    const k = R.runKpis(tree);
    expect(R.runHeadline(tree, k).detail).toMatch(/FG1 stopped at step 3 -- Upgrade \(rg-3\)/);
  });

  it("says so plainly when every run completed", () => {
    const clean = [{ name: "rg-1", verdict: "healthy", seconds: 10,
                     deviceRows: [{ name: "FG1", verdict: "healthy", failures: [] }] }];
    const k = R.runKpis(clean);
    expect(R.runHeadline(clean, k).text).toBe("All 1 run completed");
    expect(R.runHeadline(clean, k).level).toBe("healthy");
  });

  it("an empty filtered tree is not an error", () => {
    const k = R.runKpis([]);
    expect(k.runs).toBe(0);
    expect(k.successRate).toBe(0);
    expect(R.runHeadline([], k).text).toBe("No runs in scope.");
  });
});

describe("phase durations", () => {
  it("a queued step reports no duration, even with timestamps on the record", () => {
    const rows = R.phaseRows([{ stepNumber: 1, queueStatus: { itemValue: "Queued" },
                                stepStartTimestamp: 10, stepStopTimestamp: 17 }]);
    expect(rows[0].seconds).toBe(0);
  });

  it("a completed step still reports its derived duration", () => {
    const rows = R.phaseRows([{ stepNumber: 1, queueStatus: { itemValue: "Complete" },
                                stepStartTimestamp: 10, stepStopTimestamp: 17 }]);
    expect(rows[0].seconds).toBe(7);
  });
});

// ---------------------------------------------------------------------------
// TAGS
// ---------------------------------------------------------------------------
describe("tags", () => {
  test("tagList copes with every shape recordTags actually arrives in", () => {
    // Through /api/query it is an array of plain strings; elsewhere the same
    // field is an array of objects; on an untagged record it is null, not [].
    expect(R.tagList({ recordTags: ["wave04"] })).toEqual(["wave04"]);
    expect(R.tagList({ recordTags: [{ name: "wave04" }] })).toEqual(["wave04"]);
    expect(R.tagList({ recordTags: [{ itemValue: "wave04" }] })).toEqual(["wave04"]);
    expect(R.tagList({ recordTags: null })).toEqual([]);
    expect(R.tagList({})).toEqual([]);
    expect(R.tagList(null)).toEqual([]);
  });

  test("tagList dedupes case-insensitively and sorts, so a row does not reshuffle", () => {
    expect(R.tagList({ recordTags: ["b", "A", "b", "", null, "  a  "] }))
      .toEqual(["A", "b"]);
  });

  test("a run's tag set is its OWN tags plus its devices', kept distinguishable", () => {
    const devices = [
      { name: "d1", uuid: "u1", recordTags: ["edge"] },
      { name: "d2", uuid: "u2", recordTags: ["edge", "lab"] }
    ];
    const agg = [
      { device: "d1", grp: "g1", status: "Complete", total: 1, secs: 1 },
      { device: "d2", grp: "g1", status: "Complete", total: 1, secs: 1 }
    ];
    const tree = R.groupTree(
      [{ name: "g1", uuid: "g", recordTags: ["wave006"], createDate: 1 }],
      agg, [], devices);
    expect(tree[0].ownTags).toEqual(["wave006"]);
    expect(tree[0].deviceTags).toEqual(["edge", "lab"]);
    // The union is what the row renders; the two halves stay separate so the
    // template can draw "this run IS wave006" differently from "it contains
    // something tagged edge".
    expect(tree[0].tags).toEqual(["wave006", "edge", "lab"]);
  });

  test("allTags counts RUNS, because the chip sits above a list of runs", () => {
    const tree = [
      { name: "a", tags: ["wave04", "edge"] },
      { name: "b", tags: ["wave04"] },
      { name: "c", tags: [] }
    ];
    // wave04 is on two runs even if it is on twenty devices inside them: a
    // chip reading 2 must select 2 rows.
    expect(R.allTags(tree)).toEqual([
      { name: "wave04", count: 2 },
      { name: "edge", count: 1 }
    ]);
  });

  test("filtering on a run's OWN tag keeps the whole batch, not a subset", () => {
    // The wave tag lives on the run. Every device in it belongs to that wave,
    // so narrowing to the devices that happen to repeat the tag would hide
    // most of the batch the operator asked for.
    const tree = [{
      name: "g1", ownTags: ["wave006"], tags: ["wave006", "edge"],
      deviceRows: [
        { name: "d1", verdict: "healthy", tags: ["edge"], key: "g1::d1" },
        { name: "d2", verdict: "healthy", tags: [], key: "g1::d2" }
      ]
    }];
    const out = R.filterGroups(tree, "", {}, { wave006: true });
    expect(out).toHaveLength(1);
    expect(out[0].deviceRows.map((d) => d.name)).toEqual(["d1", "d2"]);
  });

  test("filtering on a DEVICE tag narrows to the devices carrying it", () => {
    const tree = [{
      name: "g1", ownTags: [], tags: ["edge", "core"],
      deviceRows: [
        { name: "d1", verdict: "healthy", tags: ["edge"], key: "g1::d1" },
        { name: "d2", verdict: "healthy", tags: ["core"], key: "g1::d2" }
      ]
    }];
    const out = R.filterGroups(tree, "", {}, { edge: true });
    expect(out[0].deviceRows.map((d) => d.name)).toEqual(["d1"]);
  });

  test("a run carrying none of the wanted tags drops out entirely", () => {
    const tree = [
      { name: "g1", ownTags: ["wave04"], tags: ["wave04"], deviceRows: [] },
      { name: "g2", ownTags: ["wave99"], tags: ["wave99"], deviceRows: [] }
    ];
    expect(R.filterGroups(tree, "", {}, { wave04: true }).map((g) => g.name))
      .toEqual(["g1"]);
  });

  test("several tags read as OR, the way a row of chips looks", () => {
    const tree = [
      { name: "g1", ownTags: ["wave04"], tags: ["wave04"], deviceRows: [] },
      { name: "g2", ownTags: ["wave06"], tags: ["wave06"], deviceRows: [] },
      { name: "g3", ownTags: ["wave99"], tags: ["wave99"], deviceRows: [] }
    ];
    expect(R.filterGroups(tree, "", {}, { wave04: true, wave06: true })
      .map((g) => g.name)).toEqual(["g1", "g2"]);
  });

  test("tags join the free-text haystack", () => {
    const tree = [{
      name: "g1", ownTags: [], tags: ["edge"],
      deviceRows: [{ name: "d1", verdict: "healthy", tags: ["edge"], key: "g1::d1" }]
    }];
    expect(R.filterGroups(tree, "edge", {}, {})).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// TIME RANGE
// ---------------------------------------------------------------------------
describe("time range", () => {
  test("the range start is an ISO string -- epoch is a 500 from the query API", () => {
    // Live-verified: `createDate gte <number>` returns a DriverException 500
    // even though createDate is STORED as an epoch float. Sending the number
    // the record carries takes the whole widget down, so the encoding is
    // pinned here rather than left to a reviewer to remember.
    const iso = R.rangeStartISO("7d", new Date("2026-09-15T12:00:00Z"));
    expect(iso).toBe("2026-09-08T12:00:00Z");
    expect(typeof iso).toBe("string");
    expect(iso).not.toMatch(/^\d+$/);
  });

  test("every offered range resolves, and 'all' means no filter at all", () => {
    R.RANGES.forEach((r) => {
      const iso = R.rangeStartISO(r.id, new Date("2026-09-15T12:00:00Z"));
      if (r.days) expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      else expect(iso).toBe("");
    });
    expect(R.rangeStartISO("all")).toBe("");
    // An unknown id must not silently become "everything since 1970".
    expect(R.rangeStartISO("nonsense")).toBe("");
  });

  test("the default range is a week", () => {
    expect(R.rangeById("7d").days).toBe(7);
    expect(R.rangeLabel("7d")).toBe("7 days");
  });
});

test("a device repeating the run's own tag is not drawn twice on the row", () => {
  // Devices are usually tagged with the wave they were dispatched in, so the
  // run tag and the device tag are the same string. Rendered as both a solid
  // and a dashed chip it reads as a duplicate-rendering bug.
  const devices = [{ name: "d1", uuid: "u1", recordTags: ["wave006", "edge"] }];
  const agg = [{ device: "d1", grp: "g1", status: "Complete", total: 1, secs: 1 }];
  const tree = R.groupTree(
    [{ name: "g1", uuid: "g", recordTags: ["wave006"], createDate: 1 }],
    agg, [], devices);
  expect(tree[0].ownTags).toEqual(["wave006"]);
  expect(tree[0].deviceTags).toEqual(["edge"]);
  // The filterable set still contains both.
  expect(tree[0].tags).toEqual(["wave006", "edge"]);
  // and filtering on it still finds the run
  expect(R.filterGroups(tree, "", {}, { wave006: true })).toHaveLength(1);
});

// ---------------------------------------------------------------------------
// THE FACET MODEL. The report's axes are now the ones the DATA has -- run
// group, device, step, automation action, status, exception -- and not a
// guess about what the automation was for.
// ---------------------------------------------------------------------------
describe("the facet model", () => {
  const AGG = [
    { grp: "rg-1", device: "FG1", action: "Upgrade Firmware", status: "Complete",
      exception: "OK", secs: 30, n: 3 },
    { grp: "rg-1", device: "FG2", action: "Diff Interfaces", status: "Fail",
      exception: "Exceptions Found", secs: 5, n: 1 },
    { grp: "rg-2", device: "FG1", action: "Diff Interfaces", status: "Complete",
      exception: "OK", secs: 8, n: 2 }
  ];
  const GROUPS = [
    { name: "rg-1", totalSteps: 6, complete: 3, tags: ["wave01"], createDate: 200 },
    { name: "rg-2", totalSteps: 2, complete: 2, tags: ["wave02"], createDate: 100 }
  ];
  const build = () => R.attachFacts(GROUPS, R.stepFacts(AGG));
  const sel = (o) => Object.assign(
    { group: {}, tag: {}, device: {}, action: {}, status: {}, exception: {} }, o);

  it("turns the aggregate into facts and hangs them off their run", () => {
    const tree = build();
    expect(tree[0].devices).toEqual(["FG1", "FG2"]);
    expect(tree[0].actions).toEqual(["Diff Interfaces", "Upgrade Firmware"]);
    expect(tree[0].exceptions).toEqual(["Exceptions Found", "OK"]);
    expect(tree[0].stepsSeen).toBe(4);
  });

  it("keeps a null facet value as a visible chip rather than dropping the row", () => {
    // A step with no automation action attached is a real thing on the box,
    // and an absent chip would silently take its steps out of every count.
    const f = R.stepFacts([{ grp: "rg-1", device: "FG1", action: null,
                             status: "Complete", exception: null, n: 1 }]);
    expect(f[0].action).toBe("(none)");
    expect(f[0].exception).toBe("(none)");
  });

  it("joins each fact to its run group's and device's OWN status, not the step's", () => {
    const f = R.stepFacts(
      [{ grp: "rg-1", device: "FG1", action: "a", status: "Complete", exception: "OK", n: 1 }],
      { "rg-1": "Complete" },
      { FG1: "Connected" });
    expect(f[0].groupStatus).toBe("Complete");
    expect(f[0].deviceStatus).toBe("Connected");
    expect(f[0].status).toBe("Complete");
  });

  it("counts every chip in STEPS, matching the pie charts", () => {
    // FG1: 3 steps (rg-1, Upgrade Firmware) + 2 steps (rg-2, Diff Interfaces) = 5.
    // FG2: 1 step (rg-1, Diff Interfaces).
    const v = R.facetVocab(build());
    expect(v.device.find((x) => x.name === "FG1").count).toBe(5);
    expect(v.device.find((x) => x.name === "FG2").count).toBe(1);
    expect(v.action.find((x) => x.name === "Diff Interfaces").count).toBe(3);
    expect(v.tag.map((t) => t.name).sort()).toEqual(["wave01", "wave02"]);
    // rg-1 carries 4 steps (3 + 1), rg-2 carries 2 -- group order is still
    // newest-first by name, not by count.
    expect(v.group.map((g) => g.name)).toEqual(["rg-2", "rg-1"]);
    expect(v.group.find((g) => g.name === "rg-1").count).toBe(4);
    expect(v.group.find((g) => g.name === "rg-2").count).toBe(2);
  });

  it("ORs within an axis and ANDs across them", () => {
    const tree = build();
    // Either device -> both runs.
    expect(R.filterRunGroups(tree, sel({ device: { FG1: true, FG2: true } }))
      .map((g) => g.name)).toEqual(["rg-1", "rg-2"]);
    // FG1 doing Diff Interfaces happens only in rg-2. Testing the two axes
    // independently would ALSO keep rg-1 (it has FG1, and it has Diff
    // Interfaces -- on a different device), and the step list under it would
    // then be empty: a row matching nothing you asked for.
    expect(R.filterRunGroups(tree, sel({
      device: { FG1: true }, action: { "Diff Interfaces": true }
    })).map((g) => g.name)).toEqual(["rg-2"]);
  });

  it("filters on step status and on step exception status separately", () => {
    const tree = build();
    expect(R.filterRunGroups(tree, sel({ status: { Fail: true } }))
      .map((g) => g.name)).toEqual(["rg-1"]);
    // NOT the same axis: a step can be Complete and still have found
    // something. Collapsing the two loses exactly the finding the run was
    // dispatched to make.
    expect(R.filterRunGroups(tree, sel({ exception: { "Exceptions Found": true } }))
      .map((g) => g.name)).toEqual(["rg-1"]);
    expect(R.filterRunGroups(tree, sel({ exception: { OK: true } }))
      .map((g) => g.name)).toEqual(["rg-1", "rg-2"]);
  });

  it("a run survives on ANY matching step, and carries only those steps", () => {
    const g = R.filterRunGroups(build(), sel({ status: { Fail: true } }))[0];
    expect(g.name).toBe("rg-1");
    expect(g.factsView).toHaveLength(1);
    expect(g.narrowed).toBe(true);
    expect(g.steps.total).toBe(1);
  });

  it("keeps a run with no steps yet under an empty or name filter, never under a step one", () => {
    const tree = R.attachFacts([{ name: "rg-9", totalSteps: 4, complete: 0, tags: [] }], []);
    expect(R.filterRunGroups(tree, sel({})).map((g) => g.name)).toEqual(["rg-9"]);
    expect(R.filterRunGroups(tree, sel({ group: { "rg-9": true } }))).toHaveLength(1);
    // It is not an answer to a question about steps it does not have.
    expect(R.filterRunGroups(tree, sel({ status: { Complete: true } }))).toHaveLength(0);
  });

  it("progresses against the run's DECLARED total until a filter narrows it", () => {
    const [rg1] = R.filterRunGroups(build(), sel({}));
    // 6 declared steps, 3 complete -- the run's own arithmetic, which counts
    // steps that have not produced a record yet.
    expect(rg1.progress).toEqual({ total: 6, complete: 3, percent: 50 });
    // Narrowed to one action, the declared total is the WRONG denominator: it
    // would draw 3 of 6 for a filter that selected 3 of 3.
    const [only] = R.filterRunGroups(build(), sel({ action: { "Upgrade Firmware": true } }));
    expect(only.progress).toEqual({ total: 3, complete: 3, percent: 100 });
  });

  it("summarises the runs ON SCREEN, not the fetch", () => {
    const all = R.runSummary(R.filterRunGroups(build(), sel({})));
    expect(all.runs).toBe(2);
    expect(all.devices).toBe(2);
    expect(all.actions).toBe(2);
    expect(all.steps).toBe(6);
    expect(all.failed).toBe(1);
    expect(all.exceptions).toBe(1);
    // Narrow it and every number follows. This widget already shipped a
    // summary that described the fetch while the list described the filter --
    // a "0 failed" tile directly above a list containing two failures.
    const one = R.runSummary(R.filterRunGroups(build(), sel({ device: { FG2: true } })));
    expect(one.runs).toBe(1);
    expect(one.steps).toBe(1);
    expect(one.failed).toBe(1);
    expect(one.actions).toBe(1);
  });

  it("names steps and actions, never an outcome the automation may not have", () => {
    const view = R.filterRunGroups(build(), sel({}));
    const line = R.runVerdictLine(view, R.runSummary(view));
    expect(line.text + " " + line.detail).not.toMatch(/upgrad/i);
    expect(line.level).toBe("failed");
  });

  it("calls a clean finished run complete, and a flagged one an exception", () => {
    const clean = R.filterRunGroups(build(), sel({ group: { "rg-2": true } }));
    expect(clean[0].verdict).toBe("healthy");
    const flagged = R.withFacts(
      { name: "x", totalSteps: 1 },
      [{ group: "x", device: "d", action: "a", status: "Complete",
         exception: "Exceptions Found", steps: 1, seconds: 1 }]);
    expect(flagged.verdict).toBe("exception");
  });

  it("orders the step list by device then step number", () => {
    const rows = R.groupStepRows([
      { device: "FG2", stepNumber: 1, step: "B", action: "a", status: "Complete", exception: "OK", secs: 1 },
      { device: "FG1", stepNumber: 2, step: "C", action: "a", status: "Fail", exception: "OK", secs: 2 },
      { device: "FG1", stepNumber: 1, step: "A", action: "a", status: "Complete", exception: "Exceptions Found", secs: 3 }
    ]);
    expect(rows.map((r) => r.device + r.stepNumber)).toEqual(["FG11", "FG12", "FG21"]);
    expect(rows[1].bad).toBe(true);
    expect(rows[0].flagged).toBe(true);
    // ngRepeat:dupes throws on a repeated track-by key.
    expect(new Set(rows.map((r) => r.key)).size).toBe(3);
  });

  it("narrows an expanded run's step list by the same chips", () => {
    const rows = R.groupStepRows([
      { device: "FG1", stepNumber: 1, step: "A", action: "Upgrade Firmware", status: "Complete", exception: "OK" },
      { device: "FG2", stepNumber: 1, step: "A", action: "Upgrade Firmware", status: "Fail", exception: "OK" }
    ]);
    expect(R.filterStepRows(rows, sel({ status: { Fail: true } }))).toHaveLength(1);
    expect(R.filterStepRows(rows, sel({}))).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// STATUS FIELD + SPELLING
// A live box showed 683 steps at queueStatus=Running while 1179 had actually
// completed, and spelled the cancel value "Canceled". Both are pinned here.
// ---------------------------------------------------------------------------
describe("step status resolution", () => {
  test("the OUTCOME field wins over the queue state", () => {
    // The exact record shape behind a run that rendered IN PROGRESS at 5/5.
    expect(R.resolveStatus("Complete", "Running")).toBe("Complete");
    expect(R.resolveStatus({ itemValue: "Complete" }, { itemValue: "Running" }))
      .toBe("Complete");
  });

  test("the queue state still answers when there is no outcome yet", () => {
    expect(R.resolveStatus(null, "Running")).toBe("Running");
    expect(R.resolveStatus("", { itemValue: "Queued" })).toBe("Queued");
  });

  test("both cancel spellings land on one canonical value", () => {
    // "Canceled" is what the ZTPF box writes; "Cancelled" is what the widget
    // used to test for. A single letter held finished runs at IN PROGRESS.
    expect(R.normalizeStatus("Canceled")).toBe("Cancelled");
    expect(R.normalizeStatus("Cancelled")).toBe("Cancelled");
    expect(R.normalizeStatus("failed")).toBe("Fail");
    expect(R.normalizeStatus("In Progress")).toBe("Running");
  });

  test("an unmapped value is reported, not silently bucketed", () => {
    R.resetUnmappedStatuses();
    expect(R.normalizeStatus("Superseded")).toBe("Superseded");
    expect(R.unmappedStatuses()).toContain("Superseded");
    R.resetUnmappedStatuses();
  });

  test("stepStatus prefers status over queueStatus on a record", () => {
    expect(R.stepStatus({ status: { itemValue: "Complete" },
                          queueStatus: { itemValue: "Running" } })).toBe("Complete");
  });

  test("a finished run with a stale queue state is not IN PROGRESS", () => {
    // Five steps, all Complete as an outcome -- the run in the screenshot.
    const facts = [1, 2, 3, 4, 5].map((n) => ({
      device: "fgt-pair-4-primary", status: "Complete",
      exception: "OK", steps: 1, seconds: 10, stepNumber: n
    }));
    const g = { name: "ztpf-1789496722", totalSteps: 5, complete: 5,
                running: false, facts };
    const c = R.withFacts(g, facts);
    expect(c.steps.running).toBe(0);
    expect(c.steps.complete).toBe(5);
    expect(c.verdict).toBe("healthy");
  });

  test("an unknown status does not masquerade as progress", () => {
    const facts = [{ device: "d1", status: "Superseded", exception: "OK",
                     steps: 3, seconds: 1, stepNumber: 1 }];
    const c = R.withFacts({ name: "g", totalSteps: 3, complete: 0,
                            running: false, facts }, facts);
    expect(c.steps.unknown).toBe(3);
    expect(c.steps.pending).toBe(0);
    expect(c.verdict).not.toBe("running");
    expect(c.steps.unknownValues.Superseded).toBe(3);
  });
});

// ===========================================================================
// 1.0.19 -- the group's own status, the step's own done flag, and the pivot
// onto devices. Every fixture below matches a shape read off a live box.
// ===========================================================================

describe("the time scale reaches the windows an operator actually asks for", () => {
  test("offers 48h, 72h, 5d, 15d and 60d alongside the originals", () => {
    expect(R.RANGES.map((r) => r.id))
      .toEqual(["24h", "48h", "72h", "5d", "7d", "15d", "30d", "60d", "90d", "all"]);
  });

  test("every range but All time resolves to a real lower bound, in ISO", () => {
    const now = new Date("2026-09-16T12:00:00Z");
    // Epoch here is a 500 DriverException from the query API -- the encoding
    // is load-bearing, not cosmetic.
    expect(R.rangeStartISO("48h", now)).toBe("2026-09-14T12:00:00Z");
    expect(R.rangeStartISO("72h", now)).toBe("2026-09-13T12:00:00Z");
    expect(R.rangeStartISO("5d", now)).toBe("2026-09-11T12:00:00Z");
    expect(R.rangeStartISO("15d", now)).toBe("2026-09-01T12:00:00Z");
    expect(R.rangeStartISO("60d", now)).toBe("2026-07-18T12:00:00Z");
    expect(R.rangeStartISO("all", now)).toBe("");
  });

  test("each new range is labelled, so no chip renders as All time by accident", () => {
    ["48h", "72h", "5d", "15d", "60d"].forEach((id) => {
      expect(R.rangeById(id)).toBeTruthy();
      expect(R.rangeLabel(id)).not.toBe("All time");
    });
  });
});

describe("a run group's verdict is its OWN status field", () => {
  // The defect this replaces: a run at 5 of 5 steps, 100% complete, badged
  // IN PROGRESS because one step's queue row had never been reset. The group
  // record said "Complete" the whole time and nothing read it.
  const facts = [{ device: "FG1", action: "Upgrade", status: "Running",
                   exception: "OK", done: true, steps: 5, seconds: 10 }];

  test("Complete on the group outranks a step that still looks like it is running", () => {
    const g = { name: "ztpf-1", status: { itemValue: "Complete" },
                totalSteps: 5, complete: 5, running: false, facts };
    expect(R.withFacts(g, facts).verdict).toBe("healthy");
  });

  test("Fail on the group is a failure even with no failed step in the cube", () => {
    const g = { name: "ztpf-1", status: { itemValue: "Fail" },
                totalSteps: 5, complete: 5, running: false, facts };
    expect(R.withFacts(g, facts).verdict).toBe("failed");
  });

  test("the spelling the box uses is normalised, both ways", () => {
    // One box says "Canceled", another "Cancelled". A single letter used to
    // drop a run into pending, and pending reads as still-running.
    expect(R.groupStatusVerdict("Canceled")).toBe("cancelled");
    expect(R.groupStatusVerdict("Cancelled")).toBe("cancelled");
    expect(R.groupStatusVerdict("completed")).toBe("healthy");
    expect(R.groupStatusVerdict("In Progress")).toBe("running");
  });

  test("the run group's Fail/Abort Detected spellings are not UNKNOWN", () => {
    expect(R.groupStatusVerdict("Fail Detected")).toBe("failed");
    expect(R.groupStatusVerdict({ itemValue: "Abort Detected" })).toBe("cancelled");
    // ztpfRunning still wins over any status
    expect(R.runVerdict({ running: true, status: "Fail Detected" })).toBe("running");
  });

  test("a status no synonym covers is its own state, never progress", () => {
    expect(R.groupStatusVerdict("Superseded")).toBe("unknown");
    expect(R.VERDICT.unknown).toBeDefined();
  });

  test("a group with NO status falls back to the step roll-up", () => {
    // A run the automation has not stamped yet still has to say something.
    expect(R.groupStatusVerdict(null)).toBe("");
    const bad = [{ device: "FG1", status: "Fail", exception: "OK", done: true, steps: 1, seconds: 1 }];
    const g = { name: "ztpf-1", totalSteps: 1, complete: 0, running: false, facts: bad };
    expect(R.withFacts(g, bad).verdict).toBe("failed");
  });
});

describe("when a run group started and finished", () => {
  test("finish is start plus the duration the platform reported", () => {
    expect(R.groupFinishedAt({ createDate: 1000, totalRunningTimeSeconds: 610,
                               modifyDate: 9999 })).toBe(1610);
  });

  test("a running group has no finish time at all", () => {
    // Not `now`: a completion time that advances every time you look at it is
    // not a completion time.
    expect(R.groupFinishedAt({ createDate: 1000, ztpfRunning: true,
                               totalRunningTimeSeconds: 610 })).toBe(0);
  });

  test("modifyDate backs it when no duration was reported", () => {
    expect(R.groupFinishedAt({ createDate: 1000, modifyDate: 1500 })).toBe(1500);
    // -1 is the platform's "still running" sentinel, not a duration.
    expect(R.groupFinishedAt({ createDate: 1000, totalRunningTimeSeconds: -1,
                               modifyDate: 1500 })).toBe(1500);
  });
});

describe("steps in flight come from stepDone and from nothing else", () => {
  // The live shape this pins: every one of these steps has finished, and every
  // one of them still carries queueStatus Running.
  const facts = [
    { device: "FG1", action: "A", status: "Complete", exception: "OK", done: true, steps: 40, seconds: 4 },
    { device: "FG1", action: "A", status: "Running", exception: "OK", done: false, steps: 2, seconds: 1 }
  ];

  test("a finished step whose queue row was never reset is NOT in flight", () => {
    const done = [{ device: "FG1", action: "A", status: "Running", exception: "OK",
                    done: true, steps: 683, seconds: 10 }];
    const c = R.withFacts({ name: "g", totalSteps: 683, complete: 683, facts: done }, done);
    expect(c.steps.inFlight).toBe(0);
    expect(c.steps.done).toBe(683);
  });

  test("the summary counts only what the platform has not marked done", () => {
    const c = R.withFacts({ name: "g", totalSteps: 42, complete: 40, facts }, facts);
    const s = R.runSummary([c]);
    expect(s.inFlight).toBe(2);
    expect(s.stepsDone).toBe(40);
  });

  test("the headline sentence uses that count, not the status roll-up", () => {
    const done = [{ device: "FG1", action: "A", status: "Running", exception: "OK",
                    done: true, steps: 5, seconds: 1 }];
    const c = R.withFacts({ name: "g", status: { itemValue: "Complete" },
                            totalSteps: 5, complete: 5, facts: done }, done);
    const s = R.runSummary([c]);
    expect(s.inFlight).toBe(0);
    expect(R.runVerdictLine([c], s).text).not.toMatch(/in flight/);
  });
});

describe("run groups done vs running, by their own declared counters", () => {
  const mk = (name, total, complete) => R.withFacts(
    { name, totalSteps: total, complete, status: { itemValue: "Complete" }, facts: [] }, []);

  test("a run that has reported every step it declared is done", () => {
    const s = R.runSummary([mk("a", 5, 5), mk("b", 10, 3), mk("c", 8, 8)]);
    expect(s.runsDone).toBe(2);
    expect(s.runsInProgress).toBe(1);
  });

  test("a run that declared no steps is neither, rather than silently done", () => {
    const s = R.runSummary([mk("a", 0, 0)]);
    expect(s.runsDone).toBe(0);
    expect(s.runsInProgress).toBe(0);
  });
});

describe("Step Run Times: min/avg/mean/max, from the STEP's own clock, not the run's", () => {
  // ONE step's own time -- the run's wall-clock span (g.seconds) is a
  // different number entirely (a run can take twenty minutes end to end
  // while every step in it ran under thirty seconds, if most of that time
  // was queued). runSummary reads f.seconds/f.steps off each fact instead --
  // exact, because the fact cube groups BY stepTimeSeconds (see
  // FACT_AGGREGATES), so every fact is a set of steps that all took
  // precisely the one time named here.
  const timedRun = (name, secs) => R.withFacts(
    { name, totalSteps: 1, complete: 1, facts: [] },
    [{ device: "d", action: "a", trigger: "t", status: "Complete",
       exception: "OK", duration: R.durationBucket(secs), done: true,
       steps: 1, seconds: secs }]);

  test("min and max are the smallest and largest TIMED step, not a rounding of the mean", () => {
    const s = R.runSummary([timedRun("a", 100), timedRun("b", 200), timedRun("c", 600)]);
    expect(s.minSeconds).toBe(100);
    expect(s.maxSeconds).toBe(600);
    expect(s.avgSeconds).toBe(300);        // (100+200+600)/3
    expect(s.minRuntime).toBe(R.humanSeconds(100));
    expect(s.maxRuntime).toBe(R.humanSeconds(600));
  });

  test("Run Group Times aggregate the GROUP's own wall-clock, not the step clock", () => {
    const g1 = R.withFacts({ name: "a", totalSteps: 1, complete: 1, seconds: 120, facts: [] }, []);
    const g2 = R.withFacts({ name: "b", totalSteps: 1, complete: 1, seconds: 480, facts: [] }, []);
    const s = R.runSummary([g1, g2]);
    expect(s.minGroupSeconds).toBe(120);
    expect(s.maxGroupSeconds).toBe(480);
    expect(s.avgGroupSeconds).toBe(300);
    expect(s.minGroupRuntime).toBe(R.humanSeconds(120));
    expect(s.maxGroupRuntime).toBe(R.humanSeconds(480));
  });

  test("an untimed run does not drag min down to zero", () => {
    const untimed = R.withFacts({ name: "z", totalSteps: 1, complete: 0, facts: [] }, []);
    const s = R.runSummary([timedRun("a", 100), untimed]);
    expect(s.minSeconds).toBe(100);
    expect(s.maxSeconds).toBe(100);
  });

  test("no timed step at all reports zero, not NaN or -Infinity", () => {
    const untimed = R.withFacts({ name: "z", totalSteps: 1, complete: 0, facts: [] }, []);
    const s = R.runSummary([untimed]);
    expect(s.minSeconds).toBe(0);
    expect(s.maxSeconds).toBe(0);
    expect(s.minRuntime).toBe("--");
    expect(s.maxRuntime).toBe("--");
  });
});

describe("summaryLines are Title Case, and Run Time/Run Groups are no longer among them", () => {
  test("every label reads as a title, not a sentence fragment", () => {
    const s = R.runSummary([R.withFacts({ name: "a", totalSteps: 2, complete: 2, facts: [
      { device: "FG1", action: "A", trigger: "T", status: "Complete", exception: "OK", done: true, steps: 2, seconds: 30 }
    ] }, [{ device: "FG1", action: "A", trigger: "T", status: "Complete", exception: "OK", done: true, steps: 2, seconds: 30 }])]);
    const lines = R.summaryLines(s);
    const byKey = {};
    lines.forEach((l) => { byKey[l.key] = l.label; });
    // NOT a fact any more -- it is the hero number at the left of the band,
    // and a figure printed twice in one box teaches that neither copy is the
    // one to read.
    expect(byKey.runs).toBeUndefined();
    expect(byKey.actions).toBe("Automation Actions");
    expect(byKey.triggers).toBe("Action Types");
    // Run Time moved to its own line in the template (summary.min/avg/mean/
    // maxRuntime, read directly) -- it must not also appear as a fact here,
    // or the widget would show it twice.
    expect(lines.some((l) => l.key === "avgRuntime")).toBe(false);
  });
});

describe("R.lineChartData buckets each STEP's own create time into the hour or day it landed", () => {
  const HOUR = 3600, DAY = 86400;
  // LOCAL midnight, not an arbitrary multiple of 86400 -- bucketing now
  // aligns to the LOCAL calendar day/hour (see bucketStart's comment on why:
  // a fixed 86400s stride off the raw epoch is UTC-day-aligned, and only
  // lines up with local midnight when the test runner's own TZ happens to be
  // UTC). Building BASE from local Date fields keeps `BASE + DAY` landing on
  // the next local day's bucket regardless of which TZ CI runs in, the same
  // way Jan 1 avoids ever landing on a DST transition.
  const BASE = Math.floor(new Date(2020, 0, 1, 0, 0, 0, 0).getTime() / 1000);
  function factAt(when, status, steps) {
    return { when: when, status: status, steps: steps };
  }
  // Columns are keyed by series LABEL (c3's own id for a data column), not
  // by the internal LINE_SERIES_DEFS key.
  function col(chart, label) {
    return chart.columns.find(function (c) { return c[0] === label; });
  }

  test("hourly buckets two steps an hour apart separately", () => {
    var facts = [
      factAt(BASE, "Complete", 3),
      factAt(BASE + HOUR, "Complete", 1),
      factAt(BASE + HOUR, "Fail", 2)
    ];
    var chart = R.lineChartData(facts, { hourly: true, now: BASE + HOUR });
    expect(chart.hourly).toBe(true);
    expect(chart.categories.length).toBe(2);
    expect(chart.totals.Complete).toBe(4);   // 3 from the first bucket + 1 from the second
    expect(chart.totals.Failed).toBe(2);
  });

  test("day buckets fold every step in the same day into one point", () => {
    var facts = [
      factAt(BASE, "Complete", 2),
      factAt(BASE + HOUR * 5, "Complete", 3),
      factAt(BASE + DAY, "Fail", 1)
    ];
    var chart = R.lineChartData(facts, { hourly: false, now: BASE + DAY });
    expect(chart.categories.length).toBe(2);
    expect(col(chart, "Complete")[1]).toBe(5);   // 2 + 3 folded into day 0
  });

  test("a fact with no `when` is skipped rather than landing in an epoch-zero bucket", () => {
    var facts = [factAt(0, "Complete", 1)];
    var chart = R.lineChartData(facts, { hourly: false });
    expect(chart.categories.length).toBe(0);
    expect(chart.columns).toEqual([]);
  });

  test("a status with no series key (e.g. Cancelled) is dropped rather than crashing", () => {
    var facts = [factAt(BASE, "Cancelled", 5)];
    var chart = R.lineChartData(facts, { hourly: false, now: BASE });
    expect(chart.categories.length).toBe(0);
    expect(chart.columns).toEqual([]);
  });

  test("R.isHourlyRange follows the picked time scale, not the step data", () => {
    expect(R.isHourlyRange("24h")).toBe(true);
    expect(R.isHourlyRange("72h")).toBe(true);
    expect(R.isHourlyRange("7d")).toBe(false);
    expect(R.isHourlyRange("all")).toBe(false);
  });

  test("a fixed range spans exactly 'range ago' through now, zero-filled where quiet", () => {
    var facts = [factAt(BASE, "Complete", 4)];
    // 3 days, daily buckets, "now" two days after the one step -- the axis
    // must cover all 3 days even though only the first has any data.
    var chart = R.lineChartData(facts, { hourly: false, rangeDays: 3, now: BASE + DAY * 2 });
    expect(chart.categories.length).toBe(3);
    expect(col(chart, "Complete").slice(1)).toEqual([4, 0, 0]);
  });

  test("All Time starts at the earliest bucket that has data, not an arbitrary fixed window", () => {
    var facts = [factAt(BASE, "Complete", 1)];
    var chart = R.lineChartData(facts, { hourly: false, rangeDays: 0, now: BASE + DAY * 5 });
    expect(chart.categories.length).toBe(6);            // BASE .. BASE+5d inclusive
  });

  test("exceptions are not a status line -- exception is a separate axis from queueStatus", () => {
    expect(R.LINE_SERIES_DEFS.map(function (d) { return d.key; })).not.toContain("exceptions");
  });

  test("colors are keyed by series label, matching the columns' own ids", () => {
    var chart = R.lineChartData([factAt(BASE, "Complete", 1)], { hourly: false, now: BASE });
    expect(chart.colors.Complete).toBe(R.LINE_SERIES_DEFS.find((d) => d.key === "complete").color);
  });

  // Regression: a 48h/72h window is hourly buckets across MULTIPLE calendar
  // days. The old label was just the hour ("3p"), which repeats once a day --
  // c3's category axis is keyed by that label string, so two distinct
  // buckets sharing a label collapsed onto one tick and read as a duplicate
  // status entry in the tooltip. See bucketLabel().
  test("hourly categories stay unique across a multi-day (48h/72h-style) span", () => {
    var facts = [
      factAt(BASE, "Complete", 1),
      factAt(BASE + DAY, "Complete", 1),      // same hour-of-day, next day
      factAt(BASE + DAY * 2, "Complete", 1)   // same hour-of-day, day after
    ];
    var chart = R.lineChartData(facts, { hourly: true, rangeDays: 3, now: BASE + DAY * 2 });
    var unique = {};
    chart.categories.forEach(function (c) { unique[c] = (unique[c] || 0) + 1; });
    Object.keys(unique).forEach(function (label) {
      expect(unique[label]).toBe(1);
    });
    // And each of the three same-hour buckets keeps its own single count
    // rather than folding into one collapsed point.
    expect(col(chart, "Complete").slice(1).filter(function (v) { return v === 1; }).length).toBe(3);
  });

  test("bucketStarts/bucketEnds carry the epoch second each bucket spans, in categories' order", () => {
    var facts = [factAt(BASE, "Complete", 1), factAt(BASE + DAY, "Complete", 1)];
    var chart = R.lineChartData(facts, { hourly: false, rangeDays: 2, now: BASE + DAY });
    expect(chart.bucketStarts).toEqual([BASE, BASE + DAY]);
    expect(chart.bucketEnds).toEqual([BASE + DAY, BASE + DAY * 2]);
  });

  test("rangeStart/rangeEnd (a picked custom date range) span exactly the picked window, zero-filled", () => {
    var facts = [factAt(BASE + DAY, "Complete", 2)];
    var chart = R.lineChartData(facts, {
      hourly: false, rangeStart: BASE, rangeEnd: BASE + DAY * 3
    });
    // BASE..BASE+3d inclusive of the day the range ends on, not the data extent.
    expect(chart.categories.length).toBe(4);
    expect(col(chart, "Complete")).toEqual(["Complete", 0, 2, 0, 0]);
  });

  // Regression: the previous bucketing used Math.floor(t / 86400) * 86400,
  // which is aligned to the UTC day, not the LOCAL one. Outside UTC that
  // makes every "daily" bucket run some-hour-to-same-hour local instead of
  // midnight-to-midnight -- found live, where a run entirely on the
  // afternoon of the 17th (US Central) landed in the bucket labelled the
  // 16th. bucketStart/bucketNext build the boundary from local Date fields
  // instead, so this must hold in whatever TZ the assertion runs in.
  test("a bucket's start is LOCAL midnight (or the local hour), not a UTC-aligned multiple of 86400/3600", () => {
    var localMidnight = new Date(BASE * 1000);
    expect(localMidnight.getHours()).toBe(0);
    expect(localMidnight.getMinutes()).toBe(0);
    var midAfternoon = BASE + HOUR * 15 + 40 * 60; // same local day, 3:40pm
    expect(R.bucketStart(midAfternoon, false)).toBe(BASE);
    var localHourStart = new Date(R.bucketStart(midAfternoon, true) * 1000);
    expect(localHourStart.getHours()).toBe(15);
    expect(localHourStart.getMinutes()).toBe(0);
  });

  test("seriesLabels lists the same labels as the columns, for c3's stacked-bar `groups` option", () => {
    var chart = R.lineChartData([factAt(BASE, "Complete", 1)], { hourly: false, now: BASE });
    expect(chart.seriesLabels).toEqual(chart.columns.map(function (c) { return c[0]; }));
  });
});

describe("R.facetPieData turns a facet's vocab into a c3 donut's columns/colors", () => {
  test("status keeps its own picklist colour", () => {
    var d = R.facetPieData("status", [{ name: "Complete", count: 3 }, { name: "Fail", count: 1 }]);
    expect(d.total).toBe(4);
    expect(d.columns).toEqual([["Complete", 3], ["Fail", 1]]);
    expect(d.colors.Complete).toBe(R.statusColor("Complete"));
  });

  test("a non-status facet cycles the neutral palette instead", () => {
    var d = R.facetPieData("device", [{ name: "FG1", count: 2 }, { name: "FG2", count: 5 }]);
    expect(d.colors.FG1).toBe(R.FACET_PALETTE[0]);
    expect(d.colors.FG2).toBe(R.FACET_PALETTE[1]);
  });
});

describe("the step list carries what a drill-down needs", () => {
  const agg = [{
    uuid: "9b4624e3", device: "fgt-pair-4-primary", stepNumber: 5,
    step: "Firmware Upgrade Confirmation", action: "Firmware Upgrade Confirmation",
    status: "Complete", queueStatus: "Running", exception: "OK",
    message: "No exceptions found.", done: true,
    startedAt: "2026-09-15 18:35:29", finishedAt: "2026-09-15 18:35:42", secs: 13
  }];

  test("the outcome wins over the queue state, row by row", () => {
    expect(R.groupStepRows(agg)[0].status).toBe("Complete");
  });

  test("the row is keyed by the step's uuid, which is unique across runs", () => {
    // device/number/name collide when the same playbook runs twice against the
    // same box, and a colliding track by is an ngRepeat:dupes throw.
    expect(R.groupStepRows(agg)[0].key).toBe("9b4624e3");
    const noId = R.groupStepRows([Object.assign({}, agg[0], { uuid: "" })])[0];
    expect(noId.key).toContain("fgt-pair-4-primary");
  });

  test("it carries the output status message the exception cell shows on hover", () => {
    expect(R.groupStepRows(agg)[0].message).toBe("No exceptions found.");
  });

  test("it carries the record's own done flag", () => {
    expect(R.groupStepRows(agg)[0].done).toBe(true);
  });

  test("a formatted UTC aggregate timestamp is converted back to epoch seconds", () => {
    // `max` over a timestamp column returns "2026-09-15 18:35:42", not the
    // epoch the record stores -- and Safari rejects that spelling from Date().
    expect(R.aggStamp("2026-09-15 18:35:42")).toBe(1789497342);
    expect(R.groupStepRows(agg)[0].finishedAt).toBe(1789497342);
    expect(R.aggStamp(null)).toBe(0);
    expect(R.aggStamp("")).toBe(0);
    expect(R.aggStamp("not a date")).toBe(0);
    expect(R.aggStamp(1789497342)).toBe(1789497342);
  });
});

describe("the device view is a pivot of the filtered runs, not a second read", () => {
  const facts = [
    { device: "FG1", action: "Upgrade", status: "Complete", exception: "OK", done: true, steps: 4, seconds: 40 },
    { device: "FG2", action: "Upgrade", status: "Fail", exception: "Exceptions Found", done: true, steps: 1, seconds: 5 }
  ];
  const older = [
    { device: "FG1", action: "Precheck", status: "Complete", exception: "OK", done: true, steps: 2, seconds: 10 }
  ];
  const view = [
    R.withFacts({ name: "ztpf-200", uuid: "g2", status: { itemValue: "Fail" },
                  totalSteps: 5, complete: 4, startedAt: 2000, finishedAt: 2600,
                  createDate: 2000, facts }, facts),
    R.withFacts({ name: "ztpf-100", uuid: "g1", status: { itemValue: "Complete" },
                  totalSteps: 2, complete: 2, startedAt: 1000, finishedAt: 1300,
                  createDate: 1000, facts: older }, older)
  ];
  const idx = R.indexDevices([
    { name: "FG1", uuid: "d1", managementIP: "198.51.100.1", platform: "FortiGate-VM64",
      status: { itemValue: "Ok" } }
  ]);

  test("one row per device across the runs on screen", () => {
    const rows = R.deviceGridRows(view, idx);
    expect(rows.map((r) => r.name).sort()).toEqual(["FG1", "FG2"]);
  });

  test("a device's steps are summed across every run in scope", () => {
    const fg1 = R.deviceGridRows(view, idx).filter((r) => r.name === "FG1")[0];
    expect(fg1.steps).toBe(6);       // 4 in the newer run, 2 in the older
    expect(fg1.runs).toBe(2);
  });

  test("the LAST run is the newest by start time, with its own clock", () => {
    const fg1 = R.deviceGridRows(view, idx).filter((r) => r.name === "FG1")[0];
    expect(fg1.lastRun).toBe("ztpf-200");
    expect(fg1.lastRunStartedAt).toBe(2000);
    expect(fg1.lastRunFinishedAt).toBe(2600);
  });

  test("the device's own status field rides along, distinct from its verdict", () => {
    // The box is fine; the run it was in was not. Collapsing the two would
    // badge a reachable device green above a list of failed steps.
    const fg1 = R.deviceGridRows(view, idx).filter((r) => r.name === "FG1")[0];
    expect(fg1.status).toBe("Ok");
    expect(fg1.verdict).toBe("healthy");
    const fg2 = R.deviceGridRows(view, idx).filter((r) => r.name === "FG2")[0];
    expect(fg2.verdict).toBe("failed");
  });

  test("a device the record fetch never returned still gets a row", () => {
    // Dropping it would make the device view's step counts disagree with the
    // run view's, off the same cube.
    const fg2 = R.deviceGridRows(view, idx).filter((r) => r.name === "FG2")[0];
    expect(fg2.orphan).toBe(true);
    expect(fg2.steps).toBe(1);
  });

  test("failures sort to the top, because that is what the grid is scanned for", () => {
    expect(R.deviceGridRows(view, idx)[0].name).toBe("FG2");
  });

  test("in flight on a device row is the done flag too", () => {
    const live = [{ device: "FG3", action: "A", status: "Complete", exception: "OK",
                    done: false, steps: 3, seconds: 1 }];
    const v = [R.withFacts({ name: "g", totalSteps: 3, complete: 0, createDate: 1, facts: live }, live)];
    const row = R.deviceGridRows(v, {})[0];
    expect(row.inFlight).toBe(3);
    expect(row.verdict).toBe("running");
  });

  test("narrowing the runs narrows the device view with them", () => {
    // The whole point of the pivot: one filter, two views, no second source.
    expect(R.deviceGridRows([view[1]], idx).map((r) => r.name)).toEqual(["FG1"]);
    expect(R.deviceGridRows([], idx)).toEqual([]);
  });
});

describe("a device's step list is the run's, minus the device column", () => {
  const rows = R.groupStepRows([
    { uuid: "a", device: "FG1", stepNumber: 2, step: "Two", status: "Complete", done: true },
    { uuid: "b", device: "FG2", stepNumber: 1, step: "One", status: "Complete", done: true },
    { uuid: "c", device: "FG1", stepNumber: 1, step: "One", status: "Complete", done: true }
  ]);

  test("only that device's steps, in execution order", () => {
    expect(R.deviceStepRows(rows, "FG1").map((r) => r.stepNumber)).toEqual([1, 2]);
    expect(R.deviceStepRows(rows, "FG2").map((r) => r.uuid)).toEqual(["b"]);
  });

  test("a device with no steps in the run yields an empty list, not everything", () => {
    expect(R.deviceStepRows(rows, "FG9")).toEqual([]);
  });
});

// ===========================================================================
// The step report renderer. outputMarkdown is written by whatever automation
// the run carried and is painted into the dashboard's own DOM, so the
// escaping guarantee is the load-bearing test here -- the formatting is the
// easy half.
// ===========================================================================
describe("the step report renders as markdown", () => {
  // Everything this is allowed to emit. Anything else in the output means a
  // report got a tag into the page.
  const ALLOWED = ["p", "br", "strong", "code", "pre", "ul", "li", "table",
                   "thead", "tbody", "tr", "th", "td", "hr", "h4", "h5", "h6"];
  const tagsIn = (html) => (html.match(/<\/?([a-zA-Z][\w-]*)/g) || [])
    .map((t) => t.replace(/<\/?/, "").toLowerCase());
  const leaks = (src) => tagsIn(R.renderMarkdown(src))
    .filter((t) => ALLOWED.indexOf(t) === -1);

  test("headings become headings, below h1", () => {
    // h4-h6: a fragment inside a dashboard must not open at h1 and break the
    // host document's outline.
    expect(R.renderMarkdown("# Device Report")).toBe(
      '<h4 class="md-h1">Device Report</h4>');
    expect(R.renderMarkdown("## Summary")).toBe('<h5 class="md-h2">Summary</h5>');
  });

  test("bold and inline code render", () => {
    expect(R.renderMarkdown("**Forticare**: `registered`")).toBe(
      '<p><strong>Forticare</strong>: <code class="md-code-inline">registered</code></p>');
  });

  test("asterisks INSIDE a code span stay literal", () => {
    // A backtick span is literal by definition; bolding through one would
    // rewrite the device output it is quoting.
    expect(R.renderMarkdown("`a**b**c`")).toContain("a**b**c");
    expect(R.renderMarkdown("`a**b**c`")).not.toContain("<strong>");
  });

  test("a bullet list becomes a list", () => {
    const html = R.renderMarkdown(" - one\n - two");
    expect(html).toBe('<ul class="md-list"><li>one</li><li>two</li></ul>');
  });

  test("a fenced block keeps its own line breaks", () => {
    const html = R.renderMarkdown("```\nset ip 1.1.1.1\nnext\n```");
    expect(html).toBe('<pre class="md-code"><code>set ip 1.1.1.1\nnext</code></pre>');
  });

  test("an unclosed fence still terminates", () => {
    // A truncated report must not swallow the rest of the document or hang.
    expect(R.renderMarkdown("```\nabc")).toBe(
      '<pre class="md-code"><code>abc</code></pre>');
  });

  test("a table with a separator row becomes a table", () => {
    const html = R.renderMarkdown("| Total | Added |\n| --- | --- |\n| 0 | 8 |");
    expect(html).toContain("<table");
    expect(html).toContain("<th>Total</th>");
    expect(html).toContain("<td>8</td>");
  });

  test("pipes WITHOUT a separator row stay text", () => {
    // These reports are full of CLI output carrying pipes; a grep line is not
    // a table, and turning one into a table destroys the output it quotes.
    const html = R.renderMarkdown("| show interface | grep -f SingleLo |");
    expect(html).not.toContain("<table");
    expect(html).toContain("grep -f SingleLo");
  });

  test("a short row is padded rather than shifting the columns under it", () => {
    const html = R.renderMarkdown("| a | b | c |\n| --- | --- | --- |\n| 1 |");
    const body = html.split("<tbody>")[1];
    expect((body.match(/<td>/g) || []).length).toBe(3);
  });

  test("an empty report renders as nothing at all", () => {
    expect(R.renderMarkdown("")).toBe("");
    expect(R.renderMarkdown(null)).toBe("");
    expect(R.renderMarkdown(undefined)).toBe("");
  });

  // ---- the guarantee ------------------------------------------------------
  test("HTML in a report is TEXT, never markup", () => {
    const html = R.renderMarkdown("<img src=x onerror=alert(1)>");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
    expect(leaks("<img src=x onerror=alert(1)>")).toEqual([]);
  });

  test("no construct lets a tag through -- script, svg, table cell, code, heading", () => {
    [
      "<img src=x onerror=alert(1)>",
      "**<script>alert(1)</script>**",
      "`<b>x</b>`",
      "| a | <script>y</script> |\n| --- | --- |\n| 1 | <i>2</i> |",
      "```\n<script>alert(1)</script>\n```",
      "# <svg onload=alert(1)>",
      " - <iframe src=//evil>"
    ].forEach((probe) => {
      expect(leaks(probe)).toEqual([]);
    });
  });

  test("a link is rendered as its own source, not as an anchor", () => {
    // Deliberate: the href is a separate injection surface (javascript:), so
    // anchors would need a scheme allow-list. No live report used one.
    const html = R.renderMarkdown("[click](javascript:alert(1))");
    expect(html).not.toContain("<a");
    expect(html).toContain("javascript:alert(1)");
  });

  test("a report cannot forge the code-span sentinel", () => {
    // The placeholder is matched as a whole token and bounded by the array it
    // came from, so literal sentinel text in a report stays literal.
    const html = R.renderMarkdown("<mdcode0> and `real`");
    // The sentinel carries a RAW "<", which escaped input cannot contain --
    // so the forged one arrives as &lt;mdcode0&gt; and stays text.
    expect(html).toContain("&lt;mdcode0&gt;");
    expect(html).toContain('<code class="md-code-inline">real</code>');
  });

  test("ampersands and quotes survive as themselves", () => {
    expect(R.renderMarkdown('a & b "c"')).toBe('<p>a &amp; b &quot;c&quot;</p>');
  });
});

describe("Run Automation helpers", () => {
  test("device query: configured status, not mid-run, projected, sorted", () => {
    const q = R.automationDeviceQuery("Ok");
    expect(q.logic).toBe("AND"); // without it SOAR silently drops the filters
    expect(q.filters).toEqual([
      { field: "status.itemValue", operator: "eq", value: "Ok" },
      { field: "ztpfRunning", operator: "neq", value: true }
    ]);
    expect(q.__selectFields).toEqual(expect.arrayContaining(["uuid", "name", "managementIP"]));
    expect(q.sort).toEqual([{ field: "name", direction: "ASC" }]);
    expect(R.automationDeviceQuery().filters[0].value).toBe("Ok");
  });

  test("route comes from the trigger step, not the playbook uuid", () => {
    const wf = {
      triggerStep: "/api/3/workflow_steps/t1",
      steps: [
        { uuid: "other", arguments: { route: "wrong-route" } },
        { uuid: "t1", arguments: { route: "15329e8f-route" } }
      ]
    };
    expect(R.automationRoute(wf)).toBe("15329e8f-route");
    // $triggerOnly may hand back just the one step, without triggerStep
    expect(R.automationRoute({ steps: [{ uuid: "x", arguments: { route: "r" } }] })).toBe("r");
    expect(R.automationRoute({ steps: [{ uuid: "x", arguments: {} }] })).toBeNull();
    expect(R.automationRoute(null)).toBeNull();
  });

  test("trigger body is what the Execute menu posts", () => {
    const body = R.automationTriggerBody("pb-1", [
      { "@id": "/api/3/ztpf_devices/a", uuid: "a" },
      { uuid: "b" }
    ]);
    expect(body).toEqual({
      __resource: "ztpf_devices",
      __uuid: "pb-1",
      records: ["/api/3/ztpf_devices/a", "/api/3/ztpf_devices/b"]
    });
  });

  test("search matches name, IP, platform or firmware, case-insensitively", () => {
    const d = { name: "FG-Branch-7", managementIP: "10.1.2.3", platform: "FortiGate-VM64", firmware: "7.6.7" };
    expect(R.automationMatches(d, "")).toBe(true);
    expect(R.automationMatches(d, "branch")).toBe(true);
    expect(R.automationMatches(d, "10.1.2")).toBe(true);
    expect(R.automationMatches(d, "vm64")).toBe(true);
    expect(R.automationMatches(d, "7.6.7")).toBe(true);
    expect(R.automationMatches(d, "fortiswitch")).toBe(false);
  });
});
