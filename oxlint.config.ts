import { defineConfig } from 'oxlint';

export default defineConfig({
  plugins: ['typescript', 'import'],
  categories: {
    correctness: 'warn',
    suspicious: 'off',
    pedantic: 'off',
    style: 'off',
    perf: 'off',
    restriction: 'off',
  },
  ignorePatterns: [
    '**/node_modules',
    '**/dist',
    'ts/.build/build',
    'www/js',
    'www/hashed',
    'www/manifest.json',
  ],
  rules: {
    // Allow at most two imports from the same source when one is `import type` and one is a value import.
    // Set 'prefer-inline': true to force inline `type` specifiers instead.
    'import/no-duplicates': 'warn',
    'no-control-regex': 'off',

    // Warnings in dev; run `oxlint --deny-warnings` in CI to fail on them.
    'no-unreachable': 'warn',
    'no-unused-private-class-members': 'warn',
    'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],

    // Disabled because tsc enforces these (see ts/tsconfig.base.json):
    'constructor-super': 'off',
    'getter-return': 'off',
    'no-const-assign': 'off',
    'no-dupe-class-members': 'off',
    'no-dupe-keys': 'off',
    'no-func-assign': 'off',
    'no-import-assign': 'off',
    'no-new-native-nonconstructor': 'off',
    'no-obj-calls': 'off',
    'no-setter-return': 'off',
    'no-this-before-super': 'off',
    'no-unused-labels': 'off', // allowUnusedLabels: false
    'no-with': 'off', // strict: true
    'valid-typeof': 'off',
    'import/default': 'off',
    'import/namespace': 'off',

    // 'sort-imports': ['warn', { ignoreCase: true, ignoreDeclarationSort: true, ignoreMemberSort: false }],

    // 'import/first': 'warn',
    // 'import/newline-after-import': 'warn',
    // 'import/no-cycle': 'warn',
    // 'import/no-self-import': 'error',
    // 'import/no-empty-named-blocks': 'warn',
    // 'import/no-unassigned-import': 'off',
    // 'import/consistent-type-specifier-style': ['warn', 'prefer-top-level'], // or 'prefer-inline'
    // 'import/extensions': ['warn', 'ignorePackages', { ts: 'always' }],

    // 'typescript/consistent-type-imports': ['warn', { prefer: 'type-imports', fixStyle: 'separate-type-imports' }],
    // 'typescript/consistent-type-exports': 'warn',
    // 'typescript/no-import-type-side-effects': 'warn',
    // 'typescript/no-explicit-any': 'off',
    // 'typescript/no-non-null-assertion': 'off',
    // 'typescript/consistent-type-definitions': ['warn', 'interface'], // or 'type'
    // 'typescript/array-type': ['warn', { default: 'array' }],

    // 'eqeqeq': ['warn', 'smart'],
    // 'prefer-const': 'warn',
    // 'no-var': 'error',
    // 'no-console': ['warn', { allow: ['warn', 'error'] }],
    // 'no-debugger': 'warn',
    // 'no-shadow': 'off',
    // 'no-empty': ['warn', { allowEmptyCatch: true }],
  },
});
