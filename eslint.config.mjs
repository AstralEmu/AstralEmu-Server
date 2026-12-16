const browserGlobals = {
  window: "readonly",
  document: "readonly",
  fetch: "readonly",
  MutationObserver: "readonly",
  setInterval: "readonly",
  console: "readonly",
  DFL: "readonly",
  SP_REACT: "readonly",
};

const nodeGlobals = {
  require: "readonly",
  module: "writable",
  __dirname: "readonly",
  console: "readonly",
  setImmediate: "readonly",
  setTimeout: "readonly",
  process: "readonly",
};

const rules = {
  "no-undef": "error",
  "no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
  "no-redeclare": "error",
  "no-shadow": "error",
  eqeqeq: ["error", "always"],
};

export default [
  {
    ignores: ["coverage/**", "node_modules/**"],
  },
  {
    files: ["docker/**/*.js"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "script",
      globals: browserGlobals,
    },
    rules,
  },
  {
    files: ["tests/node/**/*.js"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "commonjs",
      globals: nodeGlobals,
    },
    rules,
  },
];
