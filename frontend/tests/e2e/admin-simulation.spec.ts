import { expect, test, type Page, type Route } from '@playwright/test'

type SimulationState = 'STOPPED' | 'RUNNING' | 'PAUSED'
type SimulationAction = 'start' | 'pause' | 'resume' | 'stop'

interface SimulationError {
    code: string
    message: string
    correlation_id: string
}

interface SimulationTransition {
    from: SimulationState[]
    to: SimulationState
}

interface SimulationServer {
    state: SimulationState
    failNext: SimulationAction | null
    stateGate: Deferred | null
    holdStateGetOnFailure: boolean
    readonly stateGets: number[]
    readonly posts: SimulationAction[]
    readonly conflicts: SimulationAction[]
}

interface Deferred {
    promise: Promise<void>
    resolve: () => void
}

function deferred(): Deferred {
    let resolve: () => void = () => undefined
    const promise = new Promise<void>((resolvePromise) => {
        resolve = resolvePromise
    })

    return { promise, resolve }
}

const stateLabels: Record<SimulationState, string> = {
    STOPPED: 'Остановлена',
    RUNNING: 'Запущена',
    PAUSED: 'Приостановлена',
}

const actionLabels: Record<SimulationAction, string> = {
    start: 'Запустить',
    pause: 'Приостановить',
    resume: 'Возобновить',
    stop: 'Остановить',
}

const transitions: Record<SimulationAction, SimulationTransition> = {
    start: { from: ['STOPPED'], to: 'RUNNING' },
    pause: { from: ['RUNNING'], to: 'PAUSED' },
    resume: { from: ['PAUSED'], to: 'RUNNING' },
    stop: { from: ['STOPPED', 'RUNNING', 'PAUSED'], to: 'STOPPED' },
}

const invalidStateError: SimulationError = {
    code: 'INVALID_SIMULATION_STATE',
    message: 'Invalid simulation transition.',
    correlation_id: 'e2e-simulation',
}

const pollIntervalMs = 2500

function parseAction(pathname: string): SimulationAction | null {
    const action = pathname.slice('/api/v1/simulation/'.length)
    if (action === 'start' || action === 'pause' || action === 'resume' || action === 'stop') {
        return action
    }

    return null
}

async function expectNoOverflow(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
}

function actionButton(page: Page, action: SimulationAction) {
    return page.getByRole('button', { name: actionLabels[action], exact: true })
}

function stateText(page: Page, state: SimulationState) {
    // Без флага i: «Остановлена» не должна совпадать с «Приостановлена».
    return page.getByText(new RegExp(stateLabels[state])).first()
}

async function expectState(page: Page, state: SimulationState, timeout?: number) {
    await expect(stateText(page, state)).toBeVisible({ timeout })
}

async function expectActionAvailable(page: Page, action: SimulationAction) {
    await expect(actionButton(page, action)).toBeEnabled()
}

// Недопустимое действие либо отсутствует, либо заблокировано — нажать его нельзя.
async function expectActionUnavailable(page: Page, action: SimulationAction) {
    const button = actionButton(page, action)
    const count = await button.count()
    if (count > 0) {
        await expect(button).toBeDisabled()
    }
}

async function mockSimulation(page: Page, initial: SimulationState): Promise<SimulationServer> {
    const server: SimulationServer = {
        state: initial,
        failNext: null,
        stateGate: null,
        holdStateGetOnFailure: false,
        stateGets: [],
        posts: [],
        conflicts: [],
    }
    const user = {
        id: '1',
        email: 'admin@example.org',
        name: 'Тест',
        roles: ['TRADER'],
        permissions: 8,
    }

    async function handleProfile(route: Route) {
        const { pathname } = new URL(route.request().url())
        if (pathname === '/api/v1/auth/refresh') {
            await route.fulfill({
                json: { access_token: 'fixture', expires_in: 60, token_type: 'Bearer' },
            })
            return
        }
        if (pathname === '/api/v1/auth/me') {
            await route.fulfill({ json: user })
            return
        }
        if (pathname === '/api/v1/accounts') {
            await route.fulfill({ json: [] })
            return
        }

        await route.fulfill({ json: { items: [], next_after: null, next_before: null } })
    }

    async function handleState(route: Route) {
        server.stateGets.push(Date.now())
        if (server.holdStateGetOnFailure && server.stateGate !== null) {
            server.holdStateGetOnFailure = false
            await server.stateGate.promise
        }
        await route.fulfill({ json: { state: server.state } })
    }

    async function handleAction(route: Route) {
        const { pathname } = new URL(route.request().url())
        const action = parseAction(pathname)
        if (action === null || route.request().method() !== 'POST') {
            await route.fallback()
            return
        }

        server.posts.push(action)
        const transition = transitions[action]
        if (!transition.from.includes(server.state)) {
            server.conflicts.push(action)
            await route.fulfill({ status: 409, json: invalidStateError })
            return
        }

        // Сервер применяет команду до ответа: при потере ответа состояние уже изменено.
        server.state = transition.to
        if (server.failNext === action) {
            server.failNext = null
            server.holdStateGetOnFailure = server.stateGate !== null
            await route.abort('failed')
            return
        }

        await route.fulfill({ json: { state: server.state } })
    }

    await page.route('**/api/v1/**', handleProfile)
    await page.route('**/api/v1/simulation/state', handleState)
    await page.route('**/api/v1/simulation/*', handleAction)

    return server
}

test('runs the full simulation lifecycle at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    const server = await mockSimulation(page, 'STOPPED')

    await page.goto('/admin/simulation')
    await expect(page).toHaveURL('/admin/simulation')
    await expect(
        page.getByRole('heading', { level: 2, name: 'Симуляция', exact: true }),
    ).toBeVisible()
    await expectState(page, 'STOPPED')
    expect(server.posts).toEqual([])
    await expectNoOverflow(page)

    const steps: { action: SimulationAction; state: SimulationState }[] = [
        { action: 'start', state: 'RUNNING' },
        { action: 'pause', state: 'PAUSED' },
        { action: 'resume', state: 'RUNNING' },
        { action: 'stop', state: 'STOPPED' },
    ]
    for (const step of steps) {
        await actionButton(page, step.action).click()
        await expectState(page, step.state)
        await expectNoOverflow(page)
    }

    expect(server.posts).toEqual(['start', 'pause', 'resume', 'stop'])
    expect(server.conflicts).toEqual([])
    expect(server.state).toBe('STOPPED')
})

test('blocks transitions that are invalid for the current state', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    const server = await mockSimulation(page, 'STOPPED')

    await page.goto('/admin/simulation')
    await expectState(page, 'STOPPED')
    await expectActionAvailable(page, 'start')
    await expectActionUnavailable(page, 'pause')
    await expectActionUnavailable(page, 'resume')

    await actionButton(page, 'start').click()
    await expectState(page, 'RUNNING')
    await expectActionAvailable(page, 'pause')
    await expectActionUnavailable(page, 'start')
    await expectActionUnavailable(page, 'resume')

    await actionButton(page, 'pause').click()
    await expectState(page, 'PAUSED')
    await expectActionAvailable(page, 'resume')
    await expectActionUnavailable(page, 'start')
    await expectActionUnavailable(page, 'pause')

    await actionButton(page, 'resume').click()
    await expectState(page, 'RUNNING')
    await expectActionUnavailable(page, 'start')
    await expectActionUnavailable(page, 'resume')

    await actionButton(page, 'stop').click()
    await expectState(page, 'STOPPED')
    await expectActionAvailable(page, 'start')
    await expectActionUnavailable(page, 'pause')
    await expectActionUnavailable(page, 'resume')

    expect(server.posts).toEqual(['start', 'pause', 'resume', 'stop'])
    expect(server.conflicts).toEqual([])
})

test('follows external state changes by polling without auto-resume', async ({ page }) => {
    const server = await mockSimulation(page, 'STOPPED')

    await page.goto('/admin/simulation')
    await expectState(page, 'STOPPED')
    await actionButton(page, 'start').click()
    await expectState(page, 'RUNNING')
    expect(server.posts).toEqual(['start'])

    // Сервер перезапустился и сам перевёл RUNNING в PAUSED.
    server.state = 'PAUSED'
    await expectState(page, 'PAUSED', 10_000)
    const pausedGets = server.stateGets.length
    expect(server.posts).toEqual(['start'])
    expect(server.conflicts).toEqual([])

    // Следующий цикл polling: клиент не возобновляет генерацию сам.
    await expect
        .poll(() => server.stateGets.length, { timeout: 15_000 })
        .toBeGreaterThan(pausedGets)
    expect(server.posts).toEqual(['start'])

    // После перезагрузки страницы PAUSED сохраняется и требует явного возобновления.
    const beforeReloadGets = server.stateGets.length
    await page.reload()
    await expectState(page, 'PAUSED')
    await expectActionAvailable(page, 'resume')
    await expectActionUnavailable(page, 'start')
    await expectActionUnavailable(page, 'pause')
    expect(server.posts).toEqual(['start'])

    await expect
        .poll(() => server.stateGets.length, { timeout: 15_000 })
        .toBeGreaterThan(beforeReloadGets)
    expect(server.posts).toEqual(['start'])

    // Внешний запуск другим администратором виден без перезагрузки и без POST.
    server.state = 'RUNNING'
    await expectState(page, 'RUNNING', 10_000)
    expect(server.posts).toEqual(['start'])
})

test('polls the simulation state every 2500ms while the section is open', async ({ page }) => {
    const server = await mockSimulation(page, 'STOPPED')

    await page.goto('/admin/simulation')
    await expectState(page, 'STOPPED')

    await expect.poll(() => server.stateGets.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(4)
    const stamps = [...server.stateGets]
    const intervals: number[] = []
    for (let index = 1; index < stamps.length; index += 1) {
        const gap = stamps[index]! - stamps[index - 1]!
        // Первичная загрузка в StrictMode делает два запроса подряд — такие пары пропускаем.
        if (gap >= 500) {
            intervals.push(gap)
        }
    }

    expect(intervals.length).toBeGreaterThanOrEqual(2)
    for (const interval of intervals) {
        expect(interval).toBeGreaterThanOrEqual(pollIntervalMs - 200)
        expect(interval).toBeLessThanOrEqual(pollIntervalMs + 1500)
    }
    expect(server.posts).toEqual([])
})

test('reconciles a lost command response with a state read instead of repeating POST', async ({
    page,
}) => {
    const server = await mockSimulation(page, 'STOPPED')
    server.failNext = 'start'

    await page.goto('/admin/simulation')
    await expectState(page, 'STOPPED')

    // Сверочный GET после потерянного POST задерживаем, чтобы проверить промежуточный UI.
    const stateGate = deferred()
    server.stateGate = stateGate
    const getsBeforeLoss = server.stateGets.length

    await actionButton(page, 'start').click()
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('Результат команды неизвестен')
    await expect
        .poll(() => server.stateGets.length, { timeout: 10_000 })
        .toBeGreaterThan(getsBeforeLoss)

    // Пока GET не ответил, состояние не подтверждено и команды недоступны.
    await expect(alert).toBeVisible()
    await expect(alert).not.toContainText('подтверждённое состояние')
    await expect(alert).not.toContainText('выполнена')
    for (const action of ['start', 'pause', 'resume', 'stop'] as const) {
        await expect(actionButton(page, action)).toBeDisabled()
    }
    await expect(page.getByRole('button', { name: 'Обновить', exact: true })).toBeDisabled()
    expect(server.state).toBe('RUNNING')
    expect(server.posts).toEqual(['start'])
    expect(server.conflicts).toEqual([])

    // Разрешаем сверочный GET: он подтверждает RUNNING без повторного POST.
    stateGate.resolve()

    // Сервер уже перешёл в RUNNING, но ответ POST потерян.
    await expectState(page, 'RUNNING', 10_000)
    expect(server.state).toBe('RUNNING')
    expect(server.posts).toEqual(['start'])
    expect(server.conflicts).toEqual([])
    await expect(alert).toContainText('Результат команды неизвестен')
    await expect(alert).toContainText(
        'Текущий статус «Запущена» — подтверждённое состояние симуляции',
    )

    const getsAfterLoss = server.stateGets.length
    await expect
        .poll(() => server.stateGets.length, { timeout: 10_000 })
        .toBeGreaterThan(getsAfterLoss)
    expect(server.posts).toEqual(['start'])

    // Состояние из GET согласовано с UI, следующая допустимая команда снова доступна.
    await expectActionAvailable(page, 'pause')
    await actionButton(page, 'pause').click()
    await expectState(page, 'PAUSED')
    expect(server.posts).toEqual(['start', 'pause'])
})
