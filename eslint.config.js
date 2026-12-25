const js = require("@eslint/js");
const globals = require("globals");

module.exports = [
  js.configs.recommended,
  { languageOptions: { sourceType: "commonjs", globals: globals.node } },
  { files: ["MMM-EODHDStocks.js"], languageOptions: { sourceType: "script", globals: globals.browser } }
];
