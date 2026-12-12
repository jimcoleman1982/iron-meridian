import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** Folders the headless simulation (src/sim, src/core) may never import. */
const BROWSER_SIDE_FOLDERS = ['render', 'ui', 'input', 'audio', 'game', 'nl'];

/** Node built-in modules by bare name, banned in the sim. */
const NODE_BUILTINS = ['fs', 'path', 'os', 'child_process'];
const NODE_MESSAGE = 'src/sim and src/core must run in any JS environment; no Node built-ins.';

/** Float trig, float roots and clocks: results or values differ between machines. */
const BANNED_MATH = ['random', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sqrt', 'cbrt', 'hypot', 'exp', 'log', 'pow'];

/** Browser and clock globals the simulation may never touch. */
const BANNED_SIM_GLOBALS = [
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'setTimeout',
  'setInterval',
  'clearTimeout',
  'clearInterval',
  'queueMicrotask',
  'performance',
  'Date',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'Worker',
  'crypto',
  'AudioContext',
];

export default tseslint.config(
  {
    ignores: ['dist/', 'node_modules/', 'coverage/', 'public/'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      // TypeScript already reports undefined names; this rule misreads type-only globals.
      'no-undef': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['tools/**/*.ts', 'tests/**/*.ts', '*.config.ts', '*.config.js'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // The five sim rules, enforced: no browser-side imports, no DOM, no
    // clocks, no randomness outside the seeded RNG, no float trig.
    files: ['src/sim/**/*.ts', 'src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          // Bare Node module names are matched exactly, so the sim's own
          // src/sim/path folder is not mistaken for the "path" module.
          paths: NODE_BUILTINS.map((name) => ({ name, message: NODE_MESSAGE })),
          patterns: [
            {
              group: BROWSER_SIDE_FOLDERS.flatMap((f) => [`**/${f}`, `**/${f}/**`]),
              message: 'src/sim and src/core are headless: they may not import browser-side code.',
            },
            {
              group: ['pixi.js', 'pixi.js/**', '@pixi/**'],
              message: 'src/sim and src/core may not import the renderer.',
            },
            {
              group: ['node:*'],
              message: NODE_MESSAGE,
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...BANNED_SIM_GLOBALS.map((name) => ({
          name,
          message: `"${name}" is not allowed in src/sim or src/core (no DOM, clocks or I/O in the simulation).`,
        })),
      ],
      'no-restricted-properties': [
        'error',
        ...BANNED_MATH.map((property) => ({
          object: 'Math',
          property,
          message:
            property === 'random'
              ? 'Use the seeded sim RNG in src/core/rng.ts.'
              : 'Float math is not deterministic across machines. Use src/core/fixed.ts and the trig tables.',
        })),
        { object: 'Date', property: 'now', message: 'No clocks in the simulation.' },
        { object: 'performance', property: 'now', message: 'No clocks in the simulation.' },
        { object: 'globalThis', property: 'Math', message: 'Use Math directly so the fences can see the call.' },
      ],
    },
  },
);
