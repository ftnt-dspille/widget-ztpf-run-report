"use strict";

module.exports = {
  testEnvironment: "jsdom",
  testEnvironmentOptions: {
    url: "http://localhost/ztpRunReport-dev/",
  },
  testMatch: ["<rootDir>/tests/**/*.test.js"],
};
