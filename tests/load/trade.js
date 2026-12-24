import http from 'k6/http';
import exec from 'k6/execution';
import { Gauge } from 'k6/metrics';

const start = new Gauge('scenario_start_ms');

const tokens = JSON.parse(open(__ENV.TOKENS));
const markets = Number(__ENV.MARKETS);
const url = 'http://127.0.0.1:18902/api/v1/orders';
const kinds = ['maker', 'marketable', 'market', 'rest'];

export const options = {
    scenarios: {
        orders: {
            executor: 'constant-arrival-rate',
            duration: __ENV.SECONDS + 's',
            rate: Number(__ENV.RATE),
            timeUnit: '1s',
            preAllocatedVUs: 64,
            maxVUs: 64,
            gracefulStop: '20s',
        },
    },
    systemTags: ['status', 'method', 'name'],
};

export default function () {
    const iteration = exec.scenario.iterationInTest;
    if (iteration === 0) {
        start.add(exec.scenario.startTime);
    }
    const market = Math.floor(iteration / 4) % markets;
    const role = iteration % 4;
    const headers = {
        Authorization: 'Bearer ' + tokens[market * 4 + role],
        'Content-Type': 'application/json',
    };
    const order = {
        market_id: String(market + 1),
        side: role === 0 ? 'SELL' : 'BUY',
        order_type: role === 2 ? 'MARKET' : 'LIMIT',
        quantity: role === 0 ? '0.02' : '0.01',
    };
    if (role === 2) {
        order.max_quote_amount = '2';
    } else {
        order.price = ['100', '101', null, '80'][role];
    }

    const response = http.post(url, JSON.stringify(order), {
        headers, tags: { name: kinds[role] }, timeout: '10s',
    });
    if (role === 3 && response.status === 201) {
        http.del(url + '/' + response.json('id'), null, {
            headers, tags: { name: 'cancel' }, timeout: '10s',
        });
    }
}
