const app = require("./app");

module.exports = {
  version: require("./package.json").version,
  platformVersion: require("zapier-platform-core").version,
  ...app,
};
