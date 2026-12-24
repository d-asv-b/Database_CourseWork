import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import prettier from 'eslint-config-prettier/flat'
import hooks from 'eslint-plugin-react-hooks'
import refresh from 'eslint-plugin-react-refresh'
import globals from 'globals'
import ts from 'typescript-eslint'

export default defineConfig([
    globalIgnores([
        'dist',
        'coverage',
        'playwright-report',
        'test-results',
        'src/shared/api/generated/**',
    ]),
    { files: ['**/*.{ts,tsx}'], extends: [js.configs.recommended, ts.configs.recommended] },
    {
        files: ['src/**/*.{ts,tsx}'],
        extends: [hooks.configs.flat.recommended, refresh.configs.vite],
        languageOptions: { globals: globals.browser },
    },
    {
        files: ['*.js'],
        extends: [js.configs.recommended],
        languageOptions: { globals: globals.node },
    },
    prettier,
    { files: ['**/*.{js,jsx,ts,tsx}'], rules: { curly: ['error', 'all'] } },
])
