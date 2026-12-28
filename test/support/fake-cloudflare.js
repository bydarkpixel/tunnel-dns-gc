import { createServer } from 'node:http';

export const token = 'cfut_test-token-that-must-stay-secret';

/**
 * A small Cloudflare API on 127.0.0.1 that keeps its state, so tests can look at what is left.
 *
 * `intercept(request, state)` can change the state or return an answer ({ status, headers, body }) of its own.
 */
export async function startFakeCloudflare({ accounts, zones, tunnels = [], records = [], intercept, ...behaviour }) {
    const state = {
        accounts,
        zones,
        tunnels,
        records: [...records],
        requests: [],
        listedAccounts: accounts,
        maxPageSize: Infinity,
        countWithoutFilters: false,
        ...behaviour,
    };

    const server = createServer(async (incoming, outgoing) => {
        const request = await readRequest(incoming);
        state.requests.push(request);

        const answer = intercept?.(request, state) ?? answerTo(request, state);

        outgoing.writeHead(answer.status, { 'Content-Type': 'application/json', ...answer.headers });
        outgoing.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    return {
        state,
        port: server.address().port,
        names: () => state.records.map((record) => record.name).sort(),
        requests: (method) => state.requests.filter((request) => request.method === method),
        dropConnections: () => server.closeAllConnections(),
        stop: () => new Promise((resolve) => server.close(resolve)),
    };
}

export function failure(status, code, message, headers = {}) {
    return { status, headers, body: { success: false, errors: [{ code, message }], messages: [], result: null } };
}

export const forbidden = failure(403, 10000, 'Authentication error');

async function readRequest(incoming) {
    const url = new URL(incoming.url, 'http://127.0.0.1');
    let text = '';

    for await (const chunk of incoming) {
        text += chunk;
    }

    return {
        method: incoming.method,
        path: url.pathname.replace('/client/v4', ''),
        query: Object.fromEntries(url.searchParams),
        authorization: incoming.headers.authorization,
        body: text === '' ? undefined : JSON.parse(text),
    };
}

function answerTo(request, state) {
    if (request.authorization !== `Bearer ${token}`) {
        return failure(403, 9109, 'Invalid access token');
    }

    const [collection, id, child, childId] = request.path.split('/').slice(1).map(decodeURIComponent);

    switch ([collection, id && ':id', child, childId && ':id'].filter(Boolean).join('/')) {
        case 'zones':
            return page(state, request, state.zones, state.zones);
        case 'accounts':
            return page(state, request, state.listedAccounts, state.listedAccounts);
        case 'accounts/:id/cfd_tunnel':
            return tunnelsAnswer(request, state, id);
        case 'zones/:id/dns_records':
        case 'zones/:id/dns_records/:id':
            return dnsAnswer(request, state, id, childId);
        default:
            return failure(404, 7003, 'No route for the URI');
    }
}

function tunnelsAnswer(request, state, accountId) {
    const all = state.tunnels.filter((tunnel) => tunnel.account_tag === accountId);
    const wantDeleted = request.query.is_deleted === 'true';

    return page(
        state,
        request,
        all.filter((tunnel) => (tunnel.deleted_at !== null) === wantDeleted),
        all,
    );
}

function dnsAnswer(request, state, zoneId, recordId) {
    const inZone = state.records.filter((record) => record.zone_id === zoneId);

    if (recordId) {
        return recordAnswer(request, state, recordId);
    }

    if (request.method === 'POST') {
        return createRecord(request, state, zoneId);
    }

    const { name } = request.query;

    return page(
        state,
        request,
        inZone.filter((record) => !name || record.name === name),
        inZone,
    );
}

function recordAnswer(request, state, recordId) {
    const record = state.records.find(({ id }) => id === recordId);

    if (!record) {
        return failure(404, 81044, 'Record does not exist.');
    }

    if (request.method === 'DELETE') {
        state.records.splice(state.records.indexOf(record), 1);
        return success({ id: recordId });
    }

    return success(withoutZone(record));
}

function createRecord(request, state, zoneId) {
    if (state.records.some(({ zone_id: other, name }) => other === zoneId && name === request.body.name)) {
        return failure(400, 81053, 'An A, AAAA, or CNAME record with that host already exists.');
    }

    const record = { ...request.body, id: `restored-${state.records.length}`, zone_id: zoneId };
    state.records.push(record);

    return success(withoutZone(record));
}

function page(state, request, items, unfilteredItems) {
    const number = Number(request.query.page ?? 1);
    const size = Math.min(Number(request.query.per_page ?? 20), state.maxPageSize);
    const result = items.slice((number - 1) * size, number * size);

    return success(result.map(withoutZone), {
        page: number,
        per_page: size,
        count: result.length,
        total_count: (state.countWithoutFilters ? unfilteredItems : items).length,
    });
}

function success(result, resultInfo) {
    return { status: 200, body: { success: true, errors: [], messages: [], result, result_info: resultInfo } };
}

/** The real API does not send the zone ID with a record. */
export function withoutZone(item) {
    return Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'zone_id'));
}
