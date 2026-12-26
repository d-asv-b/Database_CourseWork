import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const { EXCHANGE_TEST_DB, POSTGRES_DB, SERVER_PORT = '8080' } = process.env
assert.match(EXCHANGE_TEST_DB ?? '', /^exchange_test_\d+_\d+_\d+$/)
assert.equal(POSTGRES_DB, EXCHANGE_TEST_DB)

const http = `http://127.0.0.1:${SERVER_PORT}/api/v1`
const url = `ws://127.0.0.1:${SERVER_PORT}/api/v1/events`
const sockets = []
const password = 'Integration-only-password!'

function sql(statement) {
    return execFileSync('psql', [
        '-XAqt', '-v', 'ON_ERROR_STOP=1',
        '-d', EXCHANGE_TEST_DB, '-c', statement,
    ], { encoding: 'utf8' }).trim()
}

async function request(path, body, token) {
    const method = body ? 'POST' : 'GET'
    const headers = {
        'content-type': 'application/json',
        connection: 'close',
        'x-csrf-protection': '1',
        origin: process.env.SERVER_CORS_ORIGIN,
    }
    if (token) {
        headers.authorization = `Bearer ${token}`
    }
    const response = await fetch(http + path, {
        method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000),
    })
    assert.ok(response.ok, `${method} ${path}: ${response.status}`)
    return response.json()
}

async function createUser(name) {
    const email = `${name}@websocket.example.test`
    const { id } = await request('/auth/register', { email, name, password })
    const { access_token: token } = await request('/auth/login', { email, password })
    assert.match(id, /^[1-9]\d*$/)
    return { id, token }
}

function open(subscription) {
    const socket = new WebSocket(url)
    const inbox = []
    sockets.push(socket)
    socket.addEventListener('open', () => socket.send(subscription))
    socket.addEventListener('message', ({ data }) => inbox.push(data))
    return {
        socket,
        inbox,
        async receive(expected, ack = true) {
            for (let i = 0; i < 120 && !inbox.length; ++i) {
                await sleep(25)
            }
            const [kind, credit] = (inbox.shift() ?? '').split(' ')
            assert.equal(kind, expected)
            assert.match(credit, /^[a-zA-Z0-9]{24}$/)
            if (ack) {
                socket.send(credit)
            }
        },
    }
}

try {
    const market = sql('SELECT id FROM markets ORDER BY id LIMIT 1')
    assert.match(market, /^[1-9]\d*$/)
    const owner = await createUser('Owner')
    const outsider = await createUser('Outsider')
    const own = open(`${market} ${owner.token}`)
    const other = open(`${market} ${outsider.token}`)
    const slow = open(market)
    await Promise.all([own.receive('ready'), other.receive('ready'), slow.receive('ready', false)])

    const createAccount = `
        INSERT INTO accounts (user_id, asset_id, account_type, balance)
        SELECT ${owner.id}, id, 'USER', 0 FROM assets ORDER BY id LIMIT 1;
    `
    sql(`BEGIN; ${createAccount} ROLLBACK;`)
    await sleep(750)
    assert.deepEqual(own.inbox, [])

    sql(createAccount)
    await own.receive('private')
    assert.deepEqual(other.inbox, [])

    const bookPath = `/markets/${market}/order-book?depth=5`
    const before = await request(bookPath, undefined, owner.token)
    const updateOrders = `
        UPDATE orders SET quantity = quantity + 0.001, matching_pending = false
        WHERE market_id = ${market};
    `
    sql(updateOrders)
    await Promise.all([own.receive('market'), other.receive('market')])
    assert.deepEqual(slow.inbox, [])

    own.socket.close()
    sql(updateOrders)
    await other.receive('market')
    const reconnected = open(`${market} ${owner.token}`)
    await reconnected.receive('ready')
    assert.notDeepEqual(await request(bookPath, undefined, owner.token), before)
    assert.deepEqual(slow.inbox, [])
    console.log('WebSocket COMMIT, rollback, owner isolation, backpressure and REST recovery passed')
} finally {
    for (const socket of sockets) {
        socket.close()
    }
}
