const browserGlobals = ['window', 'document', 'localStorage', 'navigator', 'requestAnimationFrame', 'setTimeout',
  'clearTimeout', 'HTMLElement', 'Element', 'URL', 'Blob', 'Worker', 'innerHeight', 'innerWidth', 'console'];

export default [
  { ignores: ['renderer/vendor/**', 'src-tauri/**', 'node_modules/**'] },
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: Object.fromEntries(browserGlobals.map(name => [name, 'readonly'])),
    },
    rules: {
      'no-unused-vars': ['error', { caughtErrors: 'none' }],
      'no-undef': 'error',
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-redeclare': 'error',
      'no-self-assign': 'error',
      'no-constant-condition': 'error',
      'no-fallthrough': 'error',
      'no-unsafe-finally': 'error',
      'no-cond-assign': 'error',
      'no-shadow': 'error',
      'eqeqeq': ['error', 'smart'],
      'no-use-before-define': ['error', { functions: false, classes: true, variables: true }],
      'prefer-const': 'error',
      'no-var': 'error',
    },
  },
];
