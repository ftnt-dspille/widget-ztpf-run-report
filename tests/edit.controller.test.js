/* Save and Cancel both shipped dead in the real SOAR shell: the controller
   guarded on `if ($uibModalInstance)`, the host provided none, and the calls
   succeeded while doing nothing. No test caught it because every test injected
   a modal instance -- the one host configuration where the bug is invisible.
   These drive each host shape the widget actually meets. */
"use strict";
global.jasmine = global.jasmine || {};
require("angular");
require("angular-mocks");
angular.module("cybersponse", []); // eslint-disable-line no-undef
require("../widget/edit.controller.js");

const ngModule = window.angular.mock.module; // eslint-disable-line no-undef
const ngInject = window.angular.mock.inject; // eslint-disable-line no-undef

describe("editZtpRunReport config editor", () => {
  let $controller, $rootScope;
  beforeEach(() => {
    ngModule("cybersponse");
    ngInject((_$controller_, _$rootScope_) => {
      $controller = _$controller_; $rootScope = _$rootScope_;
    });
  });

  const make = (locals, decorate) => {
    const $scope = $rootScope.$new();
    if (decorate) decorate($scope);
    $controller("editZtpRunReport1020DevCtrl",
      Object.assign({ $scope, $uibModalInstance: null, config: {} }, locals));
    return $scope;
  };

  it("closes through an injected $uibModalInstance when the host provides one", () => {
    const inst = { close: jest.fn(), dismiss: jest.fn() };
    const $scope = make({ $uibModalInstance: inst });
    expect($scope.save()).toBe(true);
    expect(inst.close).toHaveBeenCalledWith($scope.config);
    expect($scope.cancel()).toBe(true);
    expect(inst.dismiss).toHaveBeenCalledWith("cancel");
  });

  it("falls back to $close/$dismiss on its own scope (dashboard editor)", () => {
    const $scope = make({}, (s) => { s.$close = jest.fn(); s.$dismiss = jest.fn(); });
    expect($scope.save()).toBe(true);
    expect($scope.$close).toHaveBeenCalledWith($scope.config);
    expect($scope.cancel()).toBe(true);
    expect($scope.$dismiss).toHaveBeenCalledWith("cancel");
  });

  it("falls back to a closeSettings() handed down a parent scope", () => {
    const closeSettings = jest.fn();
    const parent = $rootScope.$new();
    parent.closeSettings = closeSettings;
    const $scope = parent.$new();
    $controller("editZtpRunReport1020DevCtrl",
      { $scope, $uibModalInstance: null, config: {} });
    expect($scope.save()).toBe(true);
    expect(closeSettings).toHaveBeenCalled();
  });

  it("reports failure -- and emits -- when the host offers no handle at all", () => {
    const $scope = make({});
    const heard = [];
    $rootScope.$on("widgetSettingsSaved", (e, cfg) => heard.push(cfg));
    expect($scope.save()).toBe(false);        // the bug: this used to be silent
    expect(heard).toHaveLength(1);
  });

  it("coerces the numeric fields before closing", () => {
    const inst = { close: jest.fn(), dismiss: jest.fn() };
    const $scope = make({ $uibModalInstance: inst,
      config: { runGroupLimit: "40", stepPage: "1500", groupPage: "", refreshSecs: "x" } });
    $scope.save();
    expect($scope.config.runGroupLimit).toBe(40);
    expect($scope.config.stepPage).toBe(1500);
    expect($scope.config.groupPage).toBe(500);   // blank -> default
    expect($scope.config.refreshSecs).toBe(0);   // NaN -> default
  });

  it("rejects a scope value the view cannot render", () => {
    const inst = { close: jest.fn(), dismiss: jest.fn() };
    const $scope = make({ $uibModalInstance: inst, config: { scope: "sideways" } });
    $scope.save();
    expect($scope.config.scope).toBe("latest");
  });

  it("keeps the saved config instead of resetting to defaults on reopen", () => {
    const $scope = make({ config: { title: "Fleet health", runGroupLimit: 5 } });
    expect($scope.config.title).toBe("Fleet health");
    expect($scope.config.runGroupLimit).toBe(5);
    expect($scope.config.stepPage).toBe(1000);   // gap filled by default
  });
});
