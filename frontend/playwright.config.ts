import { defineConfig } from '@playwright/test'

const database = process.env.EXCHANGE_TEST_DB
const isolated = database && /^exchange_test_\d+_\d+_\d+$/.test(database)
if (!isolated || database !== process.env.PGDATABASE || database !== process.env.POSTGRES_DB) {
    throw new Error('Запускайте Playwright через npm run test:e2e с временной БД.')
}

const baseURL = 'http://127.0.0.1:15173'
const apiPort = 18080

export default defineConfig({
    testDir: './tests/e2e',
    workers: 1,
    forbidOnly: Boolean(process.env.CI),
    reporter: 'line',
    use: { baseURL },
    webServer: [
        {
            command: '../backend/build/debug/exchange_backend',
            port: apiPort,
            env: {
                SERVER_HOST: '127.0.0.1',
                SERVER_PORT: String(apiPort),
                SERVER_CORS_ORIGIN: baseURL,
                AUTH_SECURE_COOKIE: 'false',
            },
        },
        {
            command: 'npm run dev -- --mode e2e --host 127.0.0.1 --port 15173 --strictPort',
            url: baseURL,
            env: { VITE_API_BASE_URL: `http://127.0.0.1:${apiPort}/api/v1` },
        },
    ],
})
