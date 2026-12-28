import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default [
    { ignores: ['node_modules/'] },
    js.configs.recommended,
    {
        languageOptions: { globals: globals.node },
        rules: {
            complexity: ['error', 10],
            curly: 'error',
            eqeqeq: 'error',
            'func-style': ['error', 'declaration', { allowArrowFunctions: true }],
            'max-depth': ['error', 4],
            'max-params': ['error', 4],
            'no-nested-ternary': 'error',
            'no-shadow': 'error',
            'no-var': 'error',
            'prefer-const': 'error',
        },
    },
    prettier,
];
