/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
"use strict";
// VIEW controller. The harness/SOAR resolves the controller name as
// `<name><numericVersion>DevCtrl` -- ztpRunReport1020DevCtrl for v1.0.0.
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
    .controller("ztpRunReport1020DevCtrl", ztpRunReport1020DevCtrl);

  ztpRunReport1020DevCtrl.$inject = ["$scope", "config", "$http", "$window", "$timeout", "$q", "$sce"];

  function ztpRunReport1020DevCtrl($scope, config, $http, $window, $timeout, $q, $sce) {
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
      layout: "groups",         // groups | answer | console | grid -- see LAYOUTS
      showTrend: true,
      showRunGroups: true,
      openInNewTab: true,       // deep links: new tab, or navigate in place
      // How many runs open themselves on load. A ZTP operator almost always
      // wants the run they just dispatched, and making them click to see it is
      // the single biggest thing that made this widget feel like a wall.
      autoExpandGroups: 1,
      // Phase lists to fetch BEFORE anyone clicks, so the first drill-down is
      // instant. Failed devices first -- they are what the click is for.
      // 0 turns prefetching off.
      prefetchDevices: 4,
      // How far back the run list reaches. The widget shipped with no date
      // axis, so it showed "the newest N runs" -- which is a different
      // question on a quiet box than on a busy one. A week is the batch an
      // operator is still answering for.
      range: "7d",
      // Tags are how this fleet is actually organised (a run carries its wave,
      // a device carries what kind of kit it is), so they are on by default.
      showTags: true
    }, config || {});

    // TWO FOLDS OF ONE CUBE, not two widgets and not four.
    //
    // The filter panel and the summary band sit ABOVE this switch and belong
    // to neither view: a chip narrows the fact cube once, and each layout is
    // a different pivot of the same narrowed cube. That is what lets the two
    // agree by construction -- the device view is built from `runsView`, the
    // very rows the run view is drawing, so there is no second source for the
    // two to drift apart.
    //
    // The Answer and Console layouts are gone. Both were flat FLEET readings
    // that counted each device once in its latest run, while everything else
    // on the page counts device-runs inside the filtered window -- two
    // different questions stacked on one screen, which is exactly how a KPI
    // tile came to read "0 failed" above a list with two failures in it.
    $scope.LAYOUTS = [
      { id: "groups", label: "RunGroups",   hint: "Run group -> its steps" },
      { id: "grid",   label: "Device Grid", hint: "Device -> the steps of its last run" }
    ];
    var LAYOUT_IDS = ["groups", "grid"];
    // Runs is the default because a ZTP device is almost never interesting on
    // its own: it was dispatched as part of a batch, and "did MY run work" is
    // the question. The flat layouts stay for fleet-wide sweeps.
    $scope.layout = LAYOUT_IDS.indexOf($scope.config.layout) >= 0
      ? $scope.config.layout : "groups";
    $scope.setLayout = function (id) {
      if (LAYOUT_IDS.indexOf(id) < 0) return;
      $scope.layout = id;
      // Switching to the device view needs the step rows its drill-downs are
      // built from. They are cached per run, so this is a no-op once warm.
      if (id === "grid") loadDeviceGridSteps();
      snapshot();
    };
    $scope.isLayout = function (id) { return $scope.layout === id; };

    // `loading` means THERE IS NOTHING TO SHOW -- it blanks the body. A timed
    // refresh must never set it: the data on screen is still true while the
    // next read is in flight, and tearing the page down to say so is the
    // flash. `refreshing` is the quiet counterpart, and it only dims a
    // timestamp -- nothing moves.
    $scope.loading = true;
    $scope.refreshing = false;
    $scope.error = null;
    $scope.refreshError = "";
    $scope.truncated = "";
    $scope.generatedAt = null;
    // ALWAYS A DOT. The search box lives inside an `ng-if`, which creates a
    // CHILD scope, and `ng-model` on a bare primitive writes a NEW property on
    // that child -- shadowing this one. The model updated, the controller never
    // saw it, and the table stayed unfiltered. Binding through an object goes
    // via the prototype chain and reaches this scope.
    $scope.filter = { q: "" };
    $scope.verdictFilter = {};       // verdict -> bool, empty object = no filter
    $scope.tagFilter = {};           // tag name -> bool, empty object = no filter
    $scope.tagVocab = [];            // [{name, count}] for the filter bar

    // ---- the facet filters ----------------------------------------------
    /** Six axes, each a {value: true} map. They are held in ONE object so the
     *  whole selection snapshots, clears and tests as a unit -- and so the
     *  template can drive every facet through the same three functions
     *  instead of six near-identical copies of them.
     *
     *  Every vocabulary below is derived from the run groups inside the
     *  current TIME SCALE, and from nothing else. The time scale is therefore
     *  not a seventh chip: it is the question the other six are asked about,
     *  which is why it gets a row to itself above them. */
    $scope.FACETS = [
      { id: "group",     label: "Run group",        hint: "Which dispatches to show" },
      { id: "tag",       label: "Tag",              hint: "Tags on the run groups in this window" },
      { id: "device",    label: "Device",           hint: "Every device that appears in these runs" },
      { id: "action",    label: "Automation action", hint: "The action behind each step" },
      { id: "status",    label: "Step status",      hint: "How the step ended" },
      { id: "exception", label: "Step exception",   hint: "Whether the step's output was clean" }
    ];
    var FACET_IDS = $scope.FACETS.map(function (f) { return f.id; });
    function blankFacets() {
      var o = {};
      FACET_IDS.forEach(function (id) { o[id] = {}; });
      return o;
    }
    $scope.facet = blankFacets();        // axis -> {value: true}
    $scope.vocab = blankFacets();        // axis -> [{name, count}] (replaced on build)
    // Which axes are drawn expanded. A fleet can have eighty run groups and
    // sixty actions in one window; eighty chips above the list IS the wall
    // this widget was built to stop being. Anything past FACET_PEEK collapses
    // to the first few plus a "+N more", and the axis remembers its own state.
    $scope.facetOpen = {};
    $scope.FACET_PEEK = 8;
    $scope.RANGES = R.RANGES;
    $scope.range = R.rangeById($scope.config.range) ? $scope.config.range : "7d";
    // Bound by ng-repeat, so it must be a STABLE reference -- see view.html.
    $scope.VERDICTS = ["failed", "running", "pending", "healthy"];
    $scope.expanded = {};            // device name -> bool (flat layouts)
    $scope.devices = [];
    $scope.groups = [];
    $scope.kpi = null;

    // ---- groups layout state ---------------------------------------------
    // Keyed by NAME / "<group>::<device>", never by object reference: every
    // rebuild (and every auto-refresh) produces fresh row objects, so a
    // reference-keyed open state would silently collapse the whole tree on the
    // first refresh. Same reason $scope.selectedName exists below.
    $scope.tree = [];                // all run groups, devices attached
    $scope.treeView = [];            // the filtered slice actually rendered
    $scope.openGroup = {};           // group name -> bool
    $scope.openDevice = {};          // "<group>::<device>" -> bool
    $scope.phases = {};              // "<group>::<device>" -> phase rows
    $scope.phaseState = {};          // same key -> "loading" | "error" | "ok"
    $scope.phaseError = {};          // same key -> message
    $scope.phasePending = {};        // same key -> bool, a request is in flight

    // ---- ZTPF run list state ---------------------------------------------
    $scope.runs = [];                // run groups in range, facts attached
    $scope.runsView = [];            // the filtered slice actually rendered
    $scope.summary = null;           // recomputed from runsView, always
    $scope.verdictLine = null;
    $scope.stepRows = {};            // run name -> step rows (all of them)
    $scope.stepState = {};           // run name -> "loading" | "error" | "ok"
    $scope.stepError = {};           // run name -> message

    // ---- device view state ------------------------------------------------
    // Rebuilt from runsView on every filter pass, so it is a pivot of the
    // rows on screen rather than a second reading of the box.
    $scope.deviceGrid = [];
    $scope.openDeviceRow = {};       // device name -> bool
    $scope.deviceStepIndex = {};     // device name -> its filtered step rows

    // ---- step drill-down state --------------------------------------------
    // The step's rendered report (outputMarkdown), fetched per step on expand.
    // Keyed by the step's uuid, which is the only thing unique across runs.
    $scope.openStep = {};            // step uuid -> bool
    $scope.stepDoc = {};             // step uuid -> markdown text
    $scope.stepDocState = {};        // step uuid -> "loading" | "error" | "ok" | "empty"
    $scope.stepDocError = {};        // step uuid -> message
    // The RENDERED report, as a trusted-HTML value. CACHED, and that is not an
    // optimisation: $sce.trustAsHtml returns a NEW wrapper object every call,
    // so rendering inside the template expression hands ng-bind-html a
    // different value on every digest and the digest never settles
    // ($rootScope:infdig -- a page that renders its text and then silently
    // stops applying ng-class).
    $scope.stepDocHtml_ = {};        // step uuid -> $sce trusted html
    $scope.stepDocRaw = {};          // step uuid -> bool, show the source

    // ---- surviving a dashboard refresh -----------------------------------
    /** The FortiSOAR dashboard has an auto-refresh of its own
     *  (`config.refreshInterval`, in minutes), and it does not ask the widget
     *  to update -- it DESTROYS the tile and constructs the controller again
     *  from nothing. That is the page flash: not a redraw, a remount. Every
     *  in-place trick the background refresh path uses is bypassed, because
     *  the scope those tricks protect no longer exists.
     *
     *  Nothing in a widget can refuse a remount. What it can do is refuse to
     *  start from an empty page: the last good render is parked on $window,
     *  which outlives the controller, and the new instance paints it on its
     *  FIRST digest -- before any request goes out. The fetch then happens in
     *  the background, exactly as it would have. What the eye sees is the same
     *  page continuing, which is what "seamless" means here.
     *
     *  Keyed by title so two tiles of this widget on one board keep their own
     *  state. Nothing here is persisted beyond the page: a reload starts clean.
     */
    var SESSION = $window.__ztpRunReportSession ||
                  ($window.__ztpRunReportSession = {});
    // The key carries the CONFIG, not just the title. Restoring a snapshot
    // taken under different settings would silently defeat them -- change the
    // default range in the modal and the restored state would put the old one
    // straight back, which looks exactly like the setting not working. A
    // settings change lands on a different key, so it mounts clean.
    var SESSION_KEY = "t:" + ($scope.config.title || "ztpRunReport") + "|" +
      [$scope.config.range, $scope.config.scope, $scope.config.layout,
       $scope.config.runGroupLimit, $scope.config.groupPage,
       $scope.config.stepPage, $scope.config.autoExpandGroups,
       $scope.config.prefetchDevices, $scope.config.showTags].join(",");
    // Long enough to cover any dashboard refresh interval, short enough that a
    // tile reopened much later loads fresh rather than showing stale numbers
    // with a stale timestamp under them.
    var SESSION_TTL_MS = 15 * 60 * 1000;

    // The rendered state, and the UI state that makes it feel continuous. The
    // phase CACHE rides along too -- an open run that had to re-fetch its
    // steps after every remount was the second-order flash.
    var SNAPSHOT_KEYS = ["tree", "groups", "allDevices", "allDeviceRecords", "devices", "treeView",
      "kpi", "runKpi", "headline", "runHeadline", "verdictSlices", "verdictDonut",
      "statusSlices", "statusDonut", "trend", "failures", "runGroupsTotal",
      "tagVocab", "truncated", "generatedAt", "selected",
      "openGroup", "openDevice", "phases", "phaseState", "phaseError",
      "verdictFilter", "tagFilter", "filter", "range",
      "facet", "vocab", "facetOpen", "facetsShown", "runs", "runsView", "summary",
      "verdictLine", "stepRows", "stepState", "stepError",
      "deviceGrid", "openDeviceRow", "deviceStepIndex", "layout",
      "openStep", "stepDoc", "stepDocState", "stepDocHtml_", "stepDocRaw"];

    function snapshot() {
      var box = { at: Date.now(), data: {} };
      SNAPSHOT_KEYS.forEach(function (k) { box.data[k] = $scope[k]; });
      SESSION[SESSION_KEY] = box;
    }
    $scope._snapshot = snapshot;

    /** Returns true if a previous render was restored, in which case the
     *  caller must refresh in the BACKGROUND rather than showing a loader. */
    function restore() {
      var box = SESSION[SESSION_KEY];
      if (!box || !box.data || !box.data.tree) return false;
      if (Date.now() - box.at > SESSION_TTL_MS) { delete SESSION[SESSION_KEY]; return false; }
      SNAPSHOT_KEYS.forEach(function (k) {
        if (box.data[k] !== undefined) $scope[k] = box.data[k];
      });
      // A request that was in flight when the tile was destroyed never lands
      // in this instance, so anything mid-flight is reset rather than left
      // showing a spinner that can never resolve.
      $scope.phasePending = {};
      Object.keys($scope.phaseState || {}).forEach(function (k) {
        if ($scope.phaseState[k] === "loading") $scope.phaseState[k] = null;
      });
      Object.keys($scope.stepState || {}).forEach(function (k) {
        if ($scope.stepState[k] === "loading") $scope.stepState[k] = null;
      });
      // The whole point is not to paint a loader over a page we already have.
      // `loading` is initialised true for a genuine cold start, and leaving it
      // set here would show "Loading ZTP fleet data..." on top of a perfectly
      // good restored render -- the flash, preserved exactly.
      $scope.loading = false;
      $scope.error = null;
      return true;
    }
    $scope._restore = restore;
    // Global state deserves a way to clear it: the tests exercise many mounts
    // in one jsdom window, where a leaked snapshot would silently satisfy
    // assertions that are meant to prove a cold mount fetches.
    $scope._clearSession = function () { $window.__ztpRunReportSession = {}; };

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
    // `recordTags` projects fine and costs almost nothing (a short array of
    // strings), which is why tags are read here rather than through a second
    // query against the tags module.
    var DEVICE_FIELDS = ["name", "managementIP", "platform", "firmware", "adom",
      "status", "connectionStatus", "configStatus", "ztpfRunning", "ztpfArtifacts",
      "ztpfManagers", "recordTags", "uuid"];
    // `status` is the run group's OWN outcome, and it is now what the row's
    // verdict says -- see ztpReport.groupStatusVerdict. `modifyDate` backs the
    // completion stamp for a group the platform reported no duration for.
    // (`totalStepsCompletePercent` is absent on some boxes; nothing reads it
    // directly -- the bar computes its own percentage.)
    var GROUP_FIELDS = ["name", "totalDevices", "totalSteps", "totalStepsComplete",
      "totalStepsCompletePercent", "totalRunningTime", "totalRunningTimeSeconds",
      "status", "ztpfRunning", "recordTags", "createDate", "modifyDate", "uuid"];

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

    // ---- the fact cube ---------------------------------------------------
    /** The filter substrate: one row per distinct
     *  (run, device, action, status, exception), with a step count and a time.
     *
     *  Every chip in the filter panel, every number in the summary and every
     *  run-row bar is a fold of THIS, which is why there is one query for the
     *  lot rather than one per axis. It has to be an aggregate and not a
     *  record page: a `groupby` on a relation returns the related record's
     *  name as a scalar, which `__selectFields` flatly cannot do -- projecting
     *  `ztpfDevices` drags the manager's entire sourceData dump along with it
     *  (that is the 14 MB that used to freeze the tab), and `ztpfAutomationActions`
     *  is the same shape.
     *
     *  Date-filtered server-side, for the same reason the run list is: the
     *  facet vocabularies must describe the window on screen, and an action
     *  chip offering something last seen in March is a chip that selects
     *  nothing. */
    var FACT_AGGREGATES = [
      { operator: "groupby", field: "ztpfRunGroups.name", alias: "grp" },
      { operator: "groupby", field: "ztpfDevices.name", alias: "device" },
      { operator: "groupby", field: "ztpfAutomationActions.name", alias: "action" },
      // status is the OUTCOME; queueStatus is the worker-queue state, which is
      // routinely left at Running on a finished step. Both are fetched so the
      // outcome can be preferred and the queue state can still answer for a
      // record that has not produced an outcome yet -- see R.resolveStatus.
      { operator: "groupby", field: "status.itemValue", alias: "status" },
      { operator: "groupby", field: "queueStatus.itemValue", alias: "queueStatus" },
      { operator: "groupby", field: "outputStatus.itemValue", alias: "exception" },
      // The record's own finished flag. "Steps in flight" is a sum over THIS
      // and not over the status vocabulary, which reports finished steps as
      // Running whenever their queue row was never reset.
      { operator: "groupby", field: "stepDone", alias: "done" },
      { operator: "sum", field: "stepTimeSeconds", alias: "secs" },
      { operator: "countdistinct", field: "*", alias: "n" }
    ];

    /** The step list under ONE expanded run: the fact cube with the step's own
     *  name and number added, scoped to that run. Same shape, same reasons,
     *  and small -- a 22-step run is 22 rows of six short strings.
     *
     *  `in`, never `eq`: `eq` on a relation is SILENTLY IGNORED by this
     *  endpoint, and a filter that is ignored does not return nothing, it
     *  returns the whole table. */
    // Grouping by `uuid` makes every row exactly ONE step, which is what the
    // list renders -- and it is the only unique key available: the same device
    // running the same numbered step in two runs collides on every other
    // column, and a colliding `track by` is an ngRepeat:dupes throw.
    //
    // `outputStatusMessage` rides along because it is a short sentence and the
    // exception cell shows it on hover. `outputMarkdown` does NOT: it is a
    // whole rendered report per step, and a run of forty would be most of a
    // megabyte for text nobody has opened. It is fetched per step, on expand.
    //
    // A `max` over a timestamp column returns a FORMATTED UTC STRING, not the
    // epoch the record stores -- R.aggStamp converts it back.
    var GROUP_STEP_AGGREGATES = [
      { operator: "groupby", field: "uuid", alias: "uuid" },
      { operator: "groupby", field: "ztpfDevices.name", alias: "device" },
      { operator: "groupby", field: "stepNumber", alias: "stepNumber" },
      { operator: "groupby", field: "name", alias: "step" },
      { operator: "groupby", field: "ztpfAutomationActions.name", alias: "action" },
      { operator: "groupby", field: "status.itemValue", alias: "status" },
      { operator: "groupby", field: "queueStatus.itemValue", alias: "queueStatus" },
      { operator: "groupby", field: "outputStatus.itemValue", alias: "exception" },
      { operator: "groupby", field: "outputStatusMessage", alias: "message" },
      { operator: "groupby", field: "stepDone", alias: "done" },
      { operator: "max", field: "stepStartTimestamp", alias: "startedAt" },
      { operator: "max", field: "stepStopTimestamp", alias: "finishedAt" },
      { operator: "sum", field: "stepTimeSeconds", alias: "secs" }
    ];

    var STEP_AGGREGATES = [
      { operator: "groupby", field: "ztpfDevices.name", alias: "device" },
      { operator: "groupby", field: "ztpfRunGroups.name", alias: "grp" },
      { operator: "groupby", field: "status.itemValue", alias: "status" },
      { operator: "groupby", field: "queueStatus.itemValue", alias: "queueStatus" },
      { operator: "sum", field: "stepTimeSeconds", alias: "secs" },
      { operator: "max", field: "createDate", alias: "newest" },
      { operator: "countdistinct", field: "*", alias: "total" }
    ];
    // Only FAILED steps come back as records -- the one place step detail is
    // read (the callout, the timeline, the CSV, the PDF). 4 of 955 on this fleet.
    var FAIL_FIELDS = ["stepNumber", "name", "triggerKey", "outputStatusMessage",
      "stepStopTimestamp", "modifyDate", "createDate", "uuid",
      "ztpfDevices", "ztpfRunGroups", "ztpfGroup"];

    // The phase list -- which named step passed, which failed, which has not
    // run yet -- is the ONE thing the aggregate cannot answer, so it is fetched
    // per (device, run), on expand, and cached.
    //
    // It is filtered on BOTH relations. The earlier version filtered on the
    // device alone, out of a well-founded fear of relation filters: `eq` on a
    // relation IS silently ignored, and a filter that quietly matches nothing
    // returns the whole table. But `in` is honoured on both, which is
    // measurable rather than a matter of trust -- an `in` against a run group
    // that does not exist returns 0 rows, where a silently-ignored filter
    // would return everything. That check is what licenses this.
    //
    // It matters a lot. A device's steps across EVERY run it has ever been in
    // is 251 rows / 1.5 MB on the lab fleet, of which the UI renders the 11
    // belonging to the run you opened. Scoped to the run, and with the two fat
    // relation objects dropped from the projection (they were only ever read
    // to do this same matching client-side, and at ~6 KB a row they were most
    // of the payload), the same list is 9.7 KB -- 157x smaller.
    //
    // `ztpfGroup` stays: it is a bare string, and some steps carry only that.
    var PHASE_FIELDS = ["stepNumber", "name", "triggerKey", "status", "queueStatus",
      "outputStatusMessage", "stepStartTimestamp", "stepStopTimestamp",
      "stepTimeSeconds", "createDate", "uuid", "ztpfGroup"];

    /** The step list for ONE run, every device in it, as an aggregate.
     *
     *  This replaced a per-DEVICE fetch. The run is the unit the operator
     *  dispatched and the unit they expand, and asking per device meant one
     *  request per row plus a device level they had to click through to reach
     *  the steps -- two clicks to see the thing the run is made of. */
    function fetchGroupSteps(groupName) {
      var url = "/api/query/" + STEP_MODULE + "?$limit=2000";
      var body = {
        logic: "AND",
        filters: [{ field: "ztpfRunGroups.name", operator: "in", value: [groupName] }],
        aggregates: GROUP_STEP_AGGREGATES
      };
      return $http.post(url, body).then(function (resp) {
        var d = (resp && resp.data) || {};
        return d["hydra:member"] || (angular.isArray(d) ? d : []);
      });
    }

    /** Fetch (once) and cache one run's steps. Cached on the run NAME, not on
     *  the row object, because every rebuild produces fresh rows -- a
     *  reference-keyed cache would miss on the first background refresh and
     *  re-query every open run on every tick. */
    function loadGroupSteps(g, opts) {
      var name = g && g.name;
      if (!name) return;
      var force = !!(opts && opts.force);
      if ($scope.stepState[name] === "loading") return;
      if ($scope.stepState[name] === "ok" && !force) return;
      // A forced re-read keeps the CURRENT rows on screen while it runs.
      // Setting "loading" would swap them for a spinner on every refresh tick,
      // which is the page flash again, one level down.
      if (!force) $scope.stepState[name] = "loading";
      $scope.stepError[name] = "";
      fetchGroupSteps(name).then(function (rows) {
        $scope.stepRows[name] = R.groupStepRows(rows || []);
        $scope.stepState[name] = "ok";
        applyFilter({ reopen: false });
        snapshot();
      }).catch(function (err) {
        if (force && $scope.stepRows[name]) return;
        $scope.stepState[name] = "error";
        $scope.stepError[name] = describe(err);
      });
    }
    $scope.loadGroupSteps = loadGroupSteps;
    $scope.retryGroupSteps = function (g) {
      $scope.stepState[g.name] = null;
      loadGroupSteps(g);
    };
    var NO_STEPS = [];
    $scope.stepsFor = function (g) { return (g && g.stepRows) || NO_STEPS; };
    $scope.stepStatusOf = function (g) { return $scope.stepState[g && g.name]; };
    $scope.stepMessage = function (g) { return $scope.stepError[g && g.name]; };

    // ---- one step's rendered report --------------------------------------
    /** `outputMarkdown` is the report a step produced -- the thing an operator
     *  opens a step to read. It is fetched ONE STEP AT A TIME, on expand.
     *
     *  It cannot ride along with the run's step list: it is a full rendered
     *  document per step, so a forty-step run would carry most of a megabyte
     *  of text that nobody has opened. That is the same mistake the
     *  unprojected step fetch made at 14 MB, one field down.
     */
    function fetchStepDoc(uuid) {
      var url = "/api/query/" + STEP_MODULE + "?$limit=1";
      var body = {
        logic: "AND",
        filters: [{ field: "uuid", operator: "eq", value: uuid }],
        __selectFields: ["uuid", "outputMarkdown", "outputStatusMessage"]
      };
      return $http.post(url, body).then(function (resp) {
        var d = (resp && resp.data) || {};
        var m = d["hydra:member"] || (angular.isArray(d) ? d : []);
        return m.length ? m[0] : null;
      });
    }

    function loadStepDoc(step) {
      var id = step && step.uuid;
      if (!id) return;
      if ($scope.stepDocState[id] === "loading") return;
      if ($scope.stepDocState[id] === "ok" || $scope.stepDocState[id] === "empty") return;
      $scope.stepDocState[id] = "loading";
      $scope.stepDocError[id] = "";
      fetchStepDoc(id).then(function (rec) {
        var text = (rec && rec.outputMarkdown) || "";
        $scope.stepDoc[id] = text;
        // Rendered ONCE, here, not per digest. R.renderMarkdown escapes the
        // report before it builds a single tag, so the HTML it returns is made
        // only of markup the widget itself emitted -- which is what makes
        // trusting it honest rather than a shrug.
        $scope.stepDocHtml_[id] = text ? $sce.trustAsHtml(R.renderMarkdown(text)) : null;
        // An empty report is a real answer -- plenty of steps produce none --
        // and it has to read differently from a failed fetch. A spinner that
        // resolves to nothing at all is indistinguishable from a broken one.
        $scope.stepDocState[id] = text ? "ok" : "empty";
        snapshot();
      }).catch(function (err) {
        $scope.stepDocState[id] = "error";
        $scope.stepDocError[id] = describe(err);
      });
    }
    $scope.loadStepDoc = loadStepDoc;

    $scope.isStepOpen = function (s) { return !!(s && $scope.openStep[s.uuid]); };
    /** Expand one step to its report. Steps with no uuid -- a row the
     *  aggregate returned without one -- are not expandable at all rather
     *  than expandable onto a permanent spinner. */
    $scope.toggleStep = function (s, $event) {
      if ($event) $event.stopPropagation();
      if (!s || !s.uuid) return;
      $scope.openStep[s.uuid] = !$scope.openStep[s.uuid];
      if ($scope.openStep[s.uuid]) loadStepDoc(s);
      snapshot();
    };
    $scope.stepDocOf = function (s) { return $scope.stepDoc[s && s.uuid] || ""; };
    /** The rendered report. Returns the CACHED trusted value -- see the note
     *  on stepDocHtml_ for why this must never render in the expression. */
    $scope.stepDocHtml = function (s) { return $scope.stepDocHtml_[s && s.uuid] || null; };
    // Raw markdown stays one click away. A renderer that quietly drops a
    // construct it does not handle is otherwise indistinguishable from a
    // report that never contained it.
    $scope.isStepRaw = function (s) { return !!(s && $scope.stepDocRaw[s.uuid]); };
    $scope.toggleStepRaw = function (s, $event) {
      if ($event) $event.stopPropagation();
      if (!s || !s.uuid) return;
      $scope.stepDocRaw[s.uuid] = !$scope.stepDocRaw[s.uuid];
    };
    $scope.stepDocStatus = function (s) { return $scope.stepDocState[s && s.uuid]; };
    $scope.stepDocMessage = function (s) { return $scope.stepDocError[s && s.uuid]; };
    $scope.retryStepDoc = function (s, $event) {
      if ($event) $event.stopPropagation();
      if (!s || !s.uuid) return;
      $scope.stepDocState[s.uuid] = null;
      loadStepDoc(s);
    };

    function fetchPhases(deviceName, groupName) {
      var url = "/api/query/" + STEP_MODULE + "?$limit=500";
      var filters = [{ field: "ztpfDevices.name", operator: "in", value: [deviceName] }];
      if (groupName) {
        filters.push({ field: "ztpfRunGroups.name", operator: "in", value: [groupName] });
      }
      var body = {
        logic: "AND",
        filters: filters,
        __selectFields: PHASE_FIELDS,
        sort: [{ field: "stepNumber", direction: "ASC" }]
      };
      return $http.post(url, body).then(function (resp) {
        var d = (resp && resp.data) || {};
        return d["hydra:member"] || (angular.isArray(d) ? d : []);
      });
    }

    /** The date filter, server-side, as the query API will actually take it.
     *
     *  ISO-8601 -- NOT epoch. `createDate gte <number>` is a 500
     *  DriverException from this endpoint even though createDate is stored as
     *  an epoch float, so sending the number the record carries takes the
     *  whole widget down. Pinned by a test for exactly that reason. */
    function rangeFilters() {
      var from = R.rangeStartISO($scope.range);
      if (!from) return [];
      return [{ field: "createDate", operator: "gte", value: from }];
    }
    $scope._rangeFilters = rangeFilters;

    function fetchAll() {
      var short = [];
      function query(mod, fields, limit, sort, filters) {
        var url = "/api/query/" + mod + "?$limit=" + encodeURIComponent(limit);
        var body = { logic: "AND", filters: filters || [], __selectFields: fields,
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
      function aggregate(mod, aggregates, limit, filters) {
        var url = "/api/query/" + mod + "?$limit=" + encodeURIComponent(limit);
        return $http.post(url, { logic: "AND", filters: filters || [], aggregates: aggregates })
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
          // A failure is an OUTCOME. Filtering the queue state here undercounted
          // the failure list: one lab box had 5 steps at queueStatus=Fail and
          // 16 at status=Fail, so eleven real failures never reached the UI.
          filters: [{ field: "status.itemValue", operator: "eq", value: "Fail" }],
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
        facts: aggregate(STEP_MODULE, FACT_AGGREGATES, AGG_LIMIT, rangeFilters()),
        failures: failedSteps(Number($scope.config.stepPage) || 1000),
        groups: query(GROUP_MODULE, GROUP_FIELDS, Number($scope.config.groupPage) || 500,
                      [{ field: "createDate", direction: "DESC" }], rangeFilters())
      }).then(function (res) {
        res.short = short;
        return res;
      });
    }

    function build(res, opts) {
      var background = !!(opts && opts.background);
      var devRows = R.deviceRowsFromAggregate(res.devices, res.stepAgg, res.failures,
                                              { scope: $scope.config.scope });
      // Steps-per-group and the per-group device list come out of the same
      // aggregate; only the failure count needs the detail slice.
      var groupRows = R.runGroupRowsFromAggregate(res.groups, res.stepAgg, res.failures, 0);

      $scope.allDevices = devRows;
      // The RAW device records, kept because the device grid needs identity
      // columns the fact cube cannot carry -- the device's own status
      // picklist above all.
      $scope.allDeviceRecords = res.devices || [];
      $scope.groups = groupRows.slice(0, Number($scope.config.runGroupLimit) || 25);
      // The hierarchy is a RESHAPE of the same aggregate, not a second fetch --
      // the cube is already grouped by {device, group, status}. See
      // ztpReport.groupDeviceRows.
      $scope.tree = R.groupTree($scope.groups, res.stepAgg, res.failures, res.devices);

      // ---- the run/step model the ZTPF board actually renders ------------
      // Note this hangs off `groups`, the RANGE-FILTERED run list, and the
      // fact cube is range-filtered by the same bound. The two agree by
      // construction, which is the only way the chip counts can be trusted:
      // a vocabulary built from a wider fetch than the list would offer chips
      // that select nothing.
      $scope.runs = R.attachFacts($scope.groups, R.stepFacts(res.facts));
      $scope.vocab = R.facetVocab($scope.runs);
      // A value can leave the window when the time scale narrows. Dropping it
      // from the live selection too stops the view being silently pinned to an
      // empty result by a chip that is no longer on screen -- which reads as
      // the widget being broken, not as the filter being stale.
      FACET_IDS.forEach(function (id) {
        var live = {};
        ($scope.vocab[id] || []).forEach(function (v) { live[v.name] = true; });
        Object.keys($scope.facet[id]).forEach(function (v) {
          if (!live[v]) delete $scope.facet[id][v];
        });
      });
      // The vocabulary comes from the RUNS on screen, not from a query. A
      // `groupby` on recordTags is a 500 from the aggregate endpoint, and the
      // tags worth offering are the ones present in the range being viewed
      // anyway -- a chip that selects nothing is worse than an absent chip.
      $scope.tagVocab = R.allTags($scope.tree);
      // A tag can leave the vocabulary when the range narrows. Dropping it
      // from the active filter too stops the view from being silently pinned
      // to an empty result by a chip that is no longer on screen.
      var live = {};
      $scope.tagVocab.forEach(function (t) { live[t.name] = true; });
      Object.keys($scope.tagFilter).forEach(function (t) {
        if (!live[t]) delete $scope.tagFilter[t];
      });
      // The FULL count, not the sliced page. "25 of 25 runs" on a box with 328
      // of them reads as "that is all there is"; the slice is a display limit
      // (config.runGroupLimit), and the footer has to say so.
      $scope.runGroupsTotal = groupRows.length;

      // Everything downstream counts the SCOPED step set -- the steps the device
      // rows actually counted -- not the raw fetch. Feeding the raw fetch to the
      // KPIs while the table counted the latest run made "failed steps" read 2
      // above a table showing one failing device: the extra failure was in a
      // PREVIOUS run that the default scope deliberately excludes. A KPI that
      // disagrees with the table under it is worse than no KPI.
      var scoped = [];
      devRows.forEach(function (r) {
        for (var k in r.counts) {
          for (var i = 0; i < r.counts[k]; i++) scoped.push({ status: k });
        }
      });
      $scope.kpi = R.kpis(devRows, groupRows, scoped);
      // The donut counts DEVICES, not steps. A step-status mix answers "how
      // busy is the fleet"; the question this report exists for is "how many
      // devices actually finished", and those two disagree badly whenever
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
      applyFilter({ reopen: !background });
      selectDefault();
      snapshot();
      // Opening a run is a courtesy on arrival, not something a timer may do
      // to a page someone is reading. A refresh that popped a newly-failed run
      // open under the cursor would be the same defect as the flash.
      if (!background) autoExpand();
      // Prefetch is a FIRST-LOAD courtesy. On a background refresh the cache is
      // already warm, and re-running it would re-issue the same queries every
      // minute for lists nobody has opened.
      if (!background) prefetchPhases();
    }

    /** Warm the phase cache for the devices someone is most likely to open.
     *
     *  Ordering is the whole point: FAILED devices in the runs that are open,
     *  then anything still running, and only then the rest. A drill-down into
     *  a failure is what this view exists for, and making that one instant is
     *  worth a handful of small queries; prefetching a fleet of healthy
     *  devices nobody will click is just load on the box.
     *
     *  Each fetch is the same cached, per-device read `toggleDevice` would
     *  make, so a click on a prefetched device costs nothing and a click on
     *  one we skipped behaves exactly as before. */
    function prefetchPhases() {
      var budget = Number($scope.config.prefetchDevices);
      if (!isFinite(budget) || budget <= 0) return;
      // NEITHER remaining layout has a per-device phase list any more: the run
      // view expands straight to its steps, and the device view reuses those
      // same rows. Warming a list nothing can click would be a handful of
      // queries per load for nothing.
      return;
      var open = [], running = [], rest = [];
      ($scope.treeView || []).forEach(function (g) {
        if (!$scope.openGroup[g.name]) return;   // only what is on screen
        (g.deviceRows || []).forEach(function (d) {
          if (d.verdict === "failed") open.push([g, d]);
          else if (d.verdict === "running") running.push([g, d]);
          else rest.push([g, d]);
        });
      });
      open.concat(running, rest).slice(0, budget).forEach(function (pair) {
        // Quiet: no "loading" state is shown for a list nobody has opened yet.
        loadPhases(pair[0], pair[1], { quiet: true });
      });
    }
    $scope._prefetchPhases = prefetchPhases;

    /** Open the newest run (or every failed one) so the page answers something
     *  before the first click. Only ever opens -- a group the user closed by
     *  hand stays closed across a refresh. */
    function autoExpand() {
      var n = Number($scope.config.autoExpandGroups);
      if (!isFinite(n) || n <= 0) return;
      var opened = 0;
      ($scope.runsView || []).forEach(function (g) {
        if (opened >= n && g.verdict !== "failed") return;
        if ($scope.openGroup[g.name] === false) return;   // closed on purpose
        $scope.openGroup[g.name] = true;
        loadGroupSteps(g);
        opened += 1;
      });
    }

    function applyFilter(opts) {
      $scope.devices = R.filterDevices($scope.allDevices || [], $scope.filter.q, $scope.verdictFilter);
      $scope.bars = R.deviceBars($scope.devices);
      $scope.treeView = R.filterGroups($scope.tree || [], $scope.filter.q,
                                       $scope.verdictFilter, $scope.tagFilter);
      // Recomputed from the FILTERED tree: the numbers above the list always
      // describe the list, including while a chip is narrowing it.
      $scope.runKpi = R.runKpis($scope.treeView, $scope.runGroupsTotal);
      $scope.runHeadline = R.runHeadline($scope.treeView, $scope.runKpi);

      // The ZTPF run list, and the summary that has to agree with it. Both
      // come out of the same call: `runsView` carries only the facts that
      // matched, and `runSummary` is a sum over exactly those. That is what
      // "the summary keeps calculating by what is shown" means mechanically
      // -- there is no second source for it to drift from.
      $scope.runsView = R.filterRunGroups($scope.runs || [], $scope.facet, $scope.filter.q);
      $scope.summary = R.runSummary($scope.runsView);
      $scope.verdictLine = R.runVerdictLine($scope.runsView, $scope.summary);
      // An open run's step list is narrowed by the same chips, so the rows
      // under a run are the rows you asked for rather than the whole run with
      // them buried in it.
      $scope.runsView.forEach(function (g) {
        var all = $scope.stepRows[g.name];
        if (!all) return;
        g.stepRows = R.filterStepRows(all, $scope.facet, $scope.filter.q);
        g.stepsHidden = all.length - g.stepRows.length;
      });
      // THE DEVICE VIEW IS A PIVOT OF THE SAME ROWS. Built from runsView, so
      // one filter panel serves both layouts and the two can never disagree
      // about what is in scope -- see ztpReport.deviceGridRows.
      $scope.deviceGrid = R.deviceGridRows($scope.runsView, R.indexDevices($scope.allDeviceRecords || []));
      // PRECOMPUTED, same as the run rows above and for the same reason: a
      // template that calls a filtering function from inside an ng-repeat
      // rebuilds that list on every digest. It settles only because the rows
      // are the same objects each time -- one map() in the wrong place and it
      // is $rootScope:infdig, which presents as a page that renders its text
      // but silently stops applying ng-class.
      //
      // Keyed by device NAME, not hung off the row object. Every rebuild
      // produces fresh rows, so anything a caller holds a reference to goes
      // stale the moment a filter or a refresh runs -- the same rule
      // openGroup, phases and stepRows all already follow.
      var stepIndex = {};
      $scope.deviceGrid.forEach(function (d) {
        var all = d.lastRun && $scope.stepRows[d.lastRun];
        if (!all) return;
        stepIndex[d.name] =
          R.deviceStepRows(R.filterStepRows(all, $scope.facet, $scope.filter.q), d.name);
      });
      $scope.deviceStepIndex = stepIndex;
      snapshot();
      // Searching is itself a drill-down: if the filter narrowed the tree to a
      // handful of runs, open them rather than making the user click again.
      // Gated on `reopen` so a background rebuild, which re-runs this with the
      // same query, cannot re-open a run the user closed after searching.
      if ((!opts || opts.reopen !== false) && $scope.anyFilter() && $scope.treeView.length <= 3) {
        $scope.treeView.forEach(function (g) { $scope.openGroup[g.name] = true; });
      }
      if ($scope.selectedName) resolveSelected();
    }
    $scope.applyFilter = applyFilter;

    // ---- facet filters ---------------------------------------------------
    $scope.facetToggle = function (axis, value) {
      var m = $scope.facet[axis];
      if (!m) return;
      if (m[value]) delete m[value]; else m[value] = true;
      applyFilter();
    };
    $scope.facetOn = function (axis, value) { return !!($scope.facet[axis] || {})[value]; };
    $scope.facetCount = function (axis) {
      return Object.keys($scope.facet[axis] || {}).length;
    };
    $scope.facetClear = function (axis) { $scope.facet[axis] = {}; applyFilter(); };
    /** Only the first FACET_PEEK chips are drawn until an axis is opened.
     *  Eighty run-group chips stacked above the list is the wall this widget
     *  exists to not be -- but an axis with something SELECTED always draws in
     *  full, because a hidden active chip is a filter the user cannot see or
     *  undo. */
    $scope.facetShown = function (axis) {
      var all = $scope.vocab[axis] || [];
      if ($scope.facetOpen[axis] || $scope.facetCount(axis)) return all;
      return all.slice(0, $scope.FACET_PEEK);
    };
    $scope.facetMore = function (axis) {
      return Math.max(0, ($scope.vocab[axis] || []).length - $scope.FACET_PEEK);
    };
    $scope.facetCollapsible = function (axis) {
      return !$scope.facetCount(axis) && $scope.facetMore(axis) > 0;
    };
    $scope.facetExpand = function (axis) {
      $scope.facetOpen[axis] = !$scope.facetOpen[axis];
    };

    /** The six axes are hidden behind a Filters toggle. They are the widest
     *  thing on the page -- six rows of wrapping chips push the run list a
     *  couple of hundred pixels down the dashboard tile, and most sessions
     *  narrow once and then read the list. So the panel opens on demand.
     *
     *  The toggle carries the number of ACTIVE selections across every axis,
     *  because a closed panel hiding an active filter is the same unseeable
     *  state that facetShown() already refuses to create within an axis. The
     *  count, and the Clear filters button beside it, are how a filtered list
     *  still explains itself while the panel is shut. */
    /** The unmapped status values behind a run's "N unknown" badge, so the
     *  tooltip can name them. A value here means the box speaks a spelling the
     *  synonym table does not, which is a one-line fix once it is visible. */
    $scope.unknownList = function (g) {
      var m = (g && g.steps && g.steps.unknownValues) || {};
      return Object.keys(m).sort().join(", ") || "none";
    };
    // ---- the device view ---------------------------------------------------
    /** A device row expands to the steps of its LAST run -- the same rows the
     *  run view draws, filtered by the same chips, minus the device column
     *  (the row you opened already names the device).
     *
     *  Those rows come from the per-run step cache, so opening a device whose
     *  run is already expanded upstairs costs nothing at all. */
    $scope.isDeviceRowOpen = function (d) { return !!(d && $scope.openDeviceRow[d.name]); };
    $scope.toggleDeviceRow = function (d) {
      if (!d) return;
      $scope.openDeviceRow[d.name] = !$scope.openDeviceRow[d.name];
      if ($scope.openDeviceRow[d.name] && d.lastRun) {
        loadGroupSteps({ name: d.lastRun });
      }
      snapshot();
    };
    // ONE shared empty array, never a fresh `[]` -- see NO_PHASES below for
    // what a new array per digest costs.
    var NO_DEVICE_STEPS = [];
    /** This run's steps, narrowed by the SAME chips the run view applies and
     *  cut to this device. Computed in applyFilter, not here: see the note
     *  there. Skipping the chip pass would list steps the filter above says
     *  are out of scope. */
    $scope.deviceStepsFor = function (d) {
      return (d && ($scope.deviceStepIndex || {})[d.name]) || NO_DEVICE_STEPS;
    };
    $scope.deviceStepState = function (d) {
      return d && d.lastRun ? $scope.stepState[d.lastRun] : null;
    };
    $scope.deviceStepError = function (d) {
      return d && d.lastRun ? $scope.stepError[d.lastRun] : "";
    };
    $scope.retryDeviceSteps = function (d) {
      if (!d || !d.lastRun) return;
      $scope.stepState[d.lastRun] = null;
      loadGroupSteps({ name: d.lastRun });
    };
    /** Re-read the step lists the OPEN device rows are drawing. Used when the
     *  layout is switched into, and by the background refresh. */
    function loadDeviceGridSteps() {
      ($scope.deviceGrid || []).forEach(function (d) {
        if ($scope.openDeviceRow[d.name] && d.lastRun) loadGroupSteps({ name: d.lastRun });
      });
    }
    $scope._loadDeviceGridSteps = loadDeviceGridSteps;
    $scope.expandAllDevices = function () {
      var rows = $scope.deviceGrid || [];
      var open = rows.some(function (d) { return !$scope.openDeviceRow[d.name]; });
      rows.forEach(function (d) {
        $scope.openDeviceRow[d.name] = open;
        if (open && d.lastRun) loadGroupSteps({ name: d.lastRun });
      });
    };

    // ---- the summary tiles are filter controls -----------------------------
    /** Clicking a summary number selects the filter that produces it.
     *
     *  The tile and the chip have to mean the same thing or this lies: the
     *  tile counts steps whose resolved status is Complete, and the chip it
     *  selects is that same value on that same axis, so the list below
     *  narrows to exactly the rows the number counted.
     *
     *  Re-clicking clears the axis, so a tile is a toggle rather than a trap
     *  -- and the panel opens, because a filter the user cannot see is the
     *  unseeable state this widget already refuses to create.
     */
    function selectFacet(axis, value) {
      var m = $scope.facet[axis] || ($scope.facet[axis] = {});
      var only = Object.keys(m).length === 1 && m[value];
      $scope.facet[axis] = {};
      if (!only) { $scope.facet[axis][value] = true; $scope.facetsShown = true; }
      applyFilter();
      snapshot();
    }
    $scope.selectFacet = selectFacet;
    $scope.filterComplete = function () { selectFacet("status", "Complete"); };
    $scope.filterFailed = function () { selectFacet("status", "Fail"); };
    $scope.filterExceptions = function () { selectFacet("exception", "Exceptions Found"); };

    $scope.facetsShown = false;
    $scope.toggleFacets = function () { $scope.facetsShown = !$scope.facetsShown; };
    $scope.facetTotal = function () {
      return FACET_IDS.reduce(function (n, id) { return n + $scope.facetCount(id); }, 0);
    };

    // ---- tag filter ------------------------------------------------------
    $scope.toggleTag = function (t) {
      $scope.tagFilter[t] = !$scope.tagFilter[t];
      if (!$scope.tagFilter[t]) delete $scope.tagFilter[t];
      applyFilter();
    };
    $scope.tagActive = function (t) { return !!$scope.tagFilter[t]; };
    $scope.clearTags = function () { $scope.tagFilter = {}; applyFilter(); };
    $scope.activeTags = function () { return Object.keys($scope.tagFilter); };

    /** Change the window the run list covers. This re-FETCHES, because the
     *  date filter is applied by the server -- narrowing client-side would
     *  still pull every run on the box and then hide most of them. */
    $scope.setRange = function (id) {
      if (!R.rangeById(id) || id === $scope.range) return;
      $scope.range = id;
      // Background, so changing the range never blanks the page.
      $scope.load({ background: true });
    };
    $scope.rangeLabel = function () { return R.rangeLabel($scope.range); };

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

    /** `load({background: true})` refreshes IN PLACE: the current page keeps
     *  rendering until the new data is ready, then the rows update through
     *  their `track by` identities. A background load never blanks the body,
     *  never collapses what is open, and never drops the phase lists -- it
     *  re-reads the open ones and swaps each array when its answer lands.
     *
     *  The first load, and only the first, is allowed to show the empty state:
     *  there is genuinely nothing to render yet. */
    $scope.load = function (opts) {
      var background = !!(opts && opts.background) && !!$scope.generatedAt;
      if (background) {
        $scope.refreshing = true;
      } else {
        $scope.loading = true;
        $scope.error = null;
        $scope.phases = {};
        $scope.phaseState = {};
        $scope.phaseError = {};
        $scope.phasePending = {};
        $scope.stepRows = {};
        $scope.stepState = {};
        $scope.stepError = {};
      }
      fetchAll().then(function (res) {
        build(res, { background: background });
        $scope.loading = false;
        $scope.refreshing = false;
        $scope.refreshError = "";
        if (background) refreshOpenPhases();
      }).catch(function (err) {
        $scope.refreshing = false;
        $scope.loading = false;
        // A failed BACKGROUND read must not replace a good page with an error
        // panel. The numbers on screen were true a minute ago and are still
        // the best answer available; say the refresh failed and leave them.
        if (background) $scope.refreshError = "Refresh failed (" + describe(err) + "). Showing the last good read.";
        else $scope.error = describe(err);
      });
    };
    $scope.refresh = function () { $scope.load({ background: true }); };

    /** Re-read the phase lists that are currently OPEN, and only those. Each
     *  swaps its own array when it arrives, so an unchanged run redraws to the
     *  identical DOM (the `track by` on the phase key holds the nodes) and a
     *  changed one updates just the steps that moved. */
    function refreshOpenPhases() {
      // Only runs that are STILL MOVING. A completed run's steps are immutable
      // -- re-reading them every minute is a query per open device that can
      // only ever return the same answer. On a board where most runs are
      // finished this is the difference between a refresh costing eight
      // queries and costing four.
      var live = {};
      ($scope.tree || []).forEach(function (g) {
        if (g.verdict === "running" || g.running) live[g.name] = true;
      });
      // Same rule for the run-level step lists: a finished run's steps are
      // immutable, so re-reading them on a timer can only ever return what is
      // already on screen.
      // Iterated over runsVIEW, not `runs`: the verdict is computed in
      // withFacts, on the filtered copies, so `runs` entries do not carry one
      // and every test against it would silently read undefined.
      ($scope.runsView || []).forEach(function (g) {
        if (!$scope.openGroup[g.name]) return;
        if (g.verdict === "running" || g.running || live[g.name]) {
          loadGroupSteps(g, { force: true });
        }
      });
      // The device view draws the per-run step lists too, so an open device
      // row on a still-moving run wants the same forced re-read.
      ($scope.deviceGrid || []).forEach(function (d) {
        if (!$scope.openDeviceRow[d.name] || !d.lastRun) return;
        if (live[d.lastRun]) loadGroupSteps({ name: d.lastRun }, { force: true });
      });
      Object.keys($scope.openDevice).forEach(function (k) {
        if (!$scope.openDevice[k]) return;
        var cut = k.indexOf("::");
        if (cut < 0) return;
        var gname = k.slice(0, cut);
        if (!live[gname]) return;
        loadPhases({ name: gname }, { name: k.slice(cut + 2) }, { force: true });
      });
    }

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
    $scope.anyFacet = function () {
      for (var i = 0; i < FACET_IDS.length; i++) {
        if (Object.keys($scope.facet[FACET_IDS[i]] || {}).length) return true;
      }
      return false;
    };
    $scope.anyFilter = function () {
      return !!($scope.filter.q || Object.keys($scope.verdictFilter).length ||
                Object.keys($scope.tagFilter).length || $scope.anyFacet());
    };
    $scope.clearFilters = function () {
      $scope.filter.q = ""; $scope.verdictFilter = {}; $scope.tagFilter = {};
      $scope.facet = blankFacets();
      applyFilter();
    };
    $scope.toggleExpand = function (name) { $scope.expanded[name] = !$scope.expanded[name]; };
    $scope.expandAll = function () {
      var open = $scope.devices.some(function (d) { return !$scope.expanded[d.name]; });
      $scope.devices.forEach(function (d) { $scope.expanded[d.name] = open; });
    };

    // ---- groups layout: expand, drill, deep-link --------------------------
    $scope.isGroupOpen = function (g) { return !!(g && $scope.openGroup[g.name]); };
    $scope.toggleGroup = function (g) {
      if (!g) return;
      // Explicit false, not delete: autoExpand() reads it to tell "never
      // touched" from "the user closed this".
      $scope.openGroup[g.name] = !$scope.openGroup[g.name];
      if ($scope.openGroup[g.name]) loadGroupSteps(g);
      snapshot();
    };
    $scope.expandAllGroups = function () {
      var rows = $scope.isLayout("groups") ? ($scope.runsView || []) : ($scope.treeView || []);
      var open = rows.some(function (g) { return !$scope.openGroup[g.name]; });
      rows.forEach(function (g) {
        $scope.openGroup[g.name] = open;
        if (open) loadGroupSteps(g);
      });
    };

    function phaseKey(g, d) { return (g && g.name ? g.name : g) + "::" + (d && d.name ? d.name : d); }
    $scope.phaseKey = phaseKey;

    $scope.isDeviceOpen = function (g, d) { return !!$scope.openDevice[phaseKey(g, d)]; };
    $scope.toggleDevice = function (g, d) {
      var k = phaseKey(g, d);
      $scope.openDevice[k] = !$scope.openDevice[k];
      if (!$scope.openDevice[k]) return;
      // Already warm from the prefetch: show it, no request, no spinner.
      if ($scope.phaseState[k] === "ok") return;
      // A quiet prefetch is in flight (it left no state behind on purpose).
      // Mark it loading so the row says so, and let the in-flight promise
      // land -- re-issuing the same query would just double the traffic.
      if ($scope.phasePending[k]) { $scope.phaseState[k] = "loading"; return; }
      loadPhases(g, d);
      snapshot();
    };

    /** Fetch (once) and cache the phase list for one device in one run.
     *  Cached on the key, not the row, so it survives a rebuild; a manual
     *  Refresh clears it, because a running device's phases go stale. */
    function loadPhases(g, d, opts) {
      var k = phaseKey(g, d);
      var force = !!(opts && opts.force);
      var quiet = !!(opts && opts.quiet);
      if ($scope.phaseState[k] === "loading") return;
      if ($scope.phaseState[k] === "ok" && !force) return;
      // A forced re-read keeps the CURRENT list rendered while it runs, and a
      // prefetch has nothing rendered to disturb. Setting "loading" in either
      // case would swap the steps for a spinner -- the flash again, one level
      // down -- or draw one under a row nobody has opened.
      if (!force && !quiet) { $scope.phaseState[k] = "loading"; }
      $scope.phasePending[k] = true;
      $scope.phaseError[k] = "";
      // The RUN is now part of the query, so what comes back is already this
      // run's steps and must NOT be re-filtered client-side. That re-filter
      // would reject all of them: it compares against `stepGroup`, which falls
      // back to the bare `ztpfGroup` string once the relation is dropped from
      // the projection -- and `ztpfGroup` holds a different identifier
      // entirely (an `add-...` batch id, not the run group name). Filtering on
      // it here would render "no steps" for every device on the box.
      fetchPhases(d.name, g.name).then(function (steps) {
        $scope.phasePending[k] = false;
        $scope.phases[k] = R.phaseRows(steps || []);
        $scope.phaseState[k] = "ok";
        // Park it: a remount should not have to re-fetch an open run's steps.
        snapshot();
      }).catch(function (err) {
        $scope.phasePending[k] = false;
        // Same rule as the page: a failed refresh leaves the last good list up.
        if (force && $scope.phases[k]) return;
        // A prefetch that fails is silent -- nothing is on screen to fail, and
        // the click that follows will retry it through the normal path.
        if (quiet) { $scope.phaseState[k] = null; return; }
        $scope.phaseState[k] = "error";
        $scope.phaseError[k] = describe(err);
      });
    }
    $scope.loadPhases = loadPhases;
    $scope.retryPhases = function (g, d) {
      var k = phaseKey(g, d);
      $scope.phaseState[k] = null;
      loadPhases(g, d);
    };
    // ONE shared empty array, never a fresh `[]`. An ng-repeat whose expression
    // returns a new array every digest never lets the digest settle
    // ($rootScope:infdig) -- and an aborted digest stops applying ng-class, so
    // the failure turns up as missing colours, not as an error anyone sees.
    var NO_PHASES = [];
    $scope.phasesFor = function (g, d) { return $scope.phases[phaseKey(g, d)] || NO_PHASES; };
    $scope.phaseStatus = function (g, d) { return $scope.phaseState[phaseKey(g, d)]; };
    $scope.phaseMessage = function (g, d) { return $scope.phaseError[phaseKey(g, d)]; };

    // ---- deep links -------------------------------------------------------
    // The view-panel route is the same one ztpAutomationGraph deep-links to.
    // A row with no uuid gets NO link rather than a dead one -- an href that
    // 404s reads as a broken widget, an absent one reads as a record we did
    // not fetch.
    function recordUrl(module, id) {
      return id ? "/modules/view-panel/" + module + "/" + id : "";
    }
    $scope.deviceUrl = function (d) { return recordUrl(DEVICE_MODULE, d && d.uuid); };
    $scope.groupUrl = function (g) { return recordUrl(GROUP_MODULE, g && g.uuid); };
    $scope.stepUrl = function (p) { return recordUrl(STEP_MODULE, p && p.uuid); };
    /** Open a record. Takes the click event so the row's own expand handler
     *  does not also fire -- a link that expands the thing you are leaving is
     *  the kind of detail that makes a page feel unfinished. */
    $scope.openRecord = function (url, $event) {
      if ($event) { $event.preventDefault(); $event.stopPropagation(); }
      if (!url) return;
      if ($scope.config.openInNewTab) $window.open(url, "_blank");
      else $window.location.href = url;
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
    /** The device view, exactly as filtered. */
    $scope.exportDeviceGridCsv = function () {
      download(stampName("devices", "csv"), R.csvDeviceGrid($scope.deviceGrid));
    };
    $scope.exportFailuresCsv = function () {
      download(stampName("failures", "csv"), R.csvFailures($scope.devices));
    };
    $scope.exportGroupDevicesCsv = function () {
      download(stampName("runs", "csv"), R.csvGroupDevices($scope.treeView));
    };
    /** The expanded step lists, exactly as filtered. Only runs that are OPEN
     *  have their steps fetched, so this exports what is on screen rather
     *  than silently firing a query per run in the window. */
    $scope.exportRunStepsCsv = function () {
      download(stampName("run-steps", "csv"), R.csvRunSteps($scope.runsView));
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
       ["Devices complete", (k.deviceSuccessRate || 0) + "%"],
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
        // BACKGROUND, always. A timer that calls the foreground load blanks the
        // widget on every tick -- the page flashes, every open run collapses,
        // and the phase list you were reading is thrown away, all to redraw
        // numbers that usually did not change.
        $scope.$applyAsync(function () { $scope.load({ background: true }); });
      }, Math.max(15, secs) * 1000);
    }
    // Park the state on the way out, so the instance the dashboard builds a
    // moment later has something to paint. $destroy is the only hook that
    // fires on a tile teardown.
    $scope.$on("$destroy", function () {
      if (timer) $window.clearInterval(timer);
      if ($scope.generatedAt) snapshot();
    });

    // A remount paints the previous page immediately and re-reads behind it;
    // a genuine first load shows the loader, because there is nothing to show.
    if (restore()) {
      $scope.load({ background: true });
    } else {
      $scope.load();
    }
  }
})();
