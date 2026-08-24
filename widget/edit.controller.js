/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
"use strict";
// EDIT controller -- the config editor. The SOAR shell opens it as a $uibModal,
// so save() must close with the config and cancel() must dismiss.
(function () {
  angular
    .module("cybersponse")
    .controller("editZtpRunReport107DevCtrl", editZtpRunReport107DevCtrl);

  // `config` is the SAVED config, injected -- not handed over on $scope. Without
  // it the editor shows stale defaults every time it reopens and closes the
  // modal with a fresh object, silently discarding the user's saved choices.
  editZtpRunReport107DevCtrl.$inject = ["$scope", "$uibModalInstance", "config"];

  function editZtpRunReport107DevCtrl($scope, $uibModalInstance, config) {
    var defaults = {
      title: "ZTP Run Report",
      scope: "latest",
      runGroupLimit: 25,
      stepPage: 1000,
      groupPage: 500,
      refreshSecs: 0,
      showTrend: true,
      showRunGroups: true
    };
    $scope.config = angular.extend({}, defaults, config || {}, $scope.config || {});
    $scope.scopeOptions = [
      { v: "latest", label: "Latest run group per device (recommended)" },
      { v: "all", label: "Every run in the fetched history" }
    ];

    // Closing the modal is NOT one contract -- it is four, and which one is
    // live depends on the host. Injected $uibModalInstance is the documented
    // path and the only one the harness provides; the dashboard/template
    // editor instead exposes $close/$dismiss straight on this scope, and some
    // hosts hand down a closeSettings() on a parent. Guarding on only the
    // first (`if ($uibModalInstance) ...`) is why Save and Cancel were both
    // dead in the real shell: the call succeeded, did nothing, and reported
    // nothing. Try every path and tell the caller whether ANY of them fired.
    function closeModal(result, dismiss) {
      if ($uibModalInstance) {
        if (dismiss) { $uibModalInstance.dismiss("cancel"); }
        else { $uibModalInstance.close(result); }
        return true;
      }
      if (typeof $scope.$dismiss === "function" && dismiss) { $scope.$dismiss("cancel"); return true; }
      if (typeof $scope.$close === "function" && !dismiss) { $scope.$close(result); return true; }
      for (var s = $scope; s; s = s.$parent) {
        if (typeof s.closeSettings === "function") { s.closeSettings(result); return true; }
      }
      // Last resort: let the host hear about it even if it gave us no handle.
      $scope.$emit(dismiss ? "widgetSettingsDismissed" : "widgetSettingsSaved", result);
      return false;
    }

    $scope.save = function () {
      // Coerce the numeric fields: an <input type=number> hands back a string
      // when the user types, and the view does arithmetic on these.
      ["runGroupLimit", "stepPage", "groupPage", "refreshSecs"].forEach(function (k) {
        $scope.config[k] = Number($scope.config[k]) || defaults[k];
      });
      if (["latest", "all"].indexOf($scope.config.scope) === -1) $scope.config.scope = "latest";
      return closeModal($scope.config, false);
    };
    $scope.cancel = function () {
      return closeModal(null, true);
    };
  }
})();
