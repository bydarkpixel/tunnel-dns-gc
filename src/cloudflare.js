import { setTimeout as sleep } from 'node:timers/promises';
import { ApiError, StopError } from './errors.js';

const maxRetries = 3;
const defaultWaitSeconds = 30;
// Cloudflare blocks for up to five minutes after the rate limit.
const maxWaitSeconds = 330;
const timeoutMilliseconds = 60_000;

export function createClient({ token, baseUrl, notify }) {
    async function request(method, path, { query = {}, body } = {}) {
        const url = new URL(baseUrl + path);
        Object.entries(query).forEach(([name, value]) => url.searchParams.set(name, value));

        for (let retries = 0; ; retries++) {
            const response = await send(method, url, body);

            if (response.status !== 429) {
                return readAnswer(method, response);
            }

            const seconds = waitSeconds(response);

            if (retries === maxRetries || seconds > maxWaitSeconds) {
                throw new ApiError('Cloudflare still limits the number of requests. Try again later.', 429);
            }

            notify(`Too many requests, waiting ${seconds} s.`);
            await sleep(seconds * 1000);
        }
    }

    async function send(method, url, body) {
        try {
            const response = await fetch(url, {
                method,
                // A redirect could send the token to another host.
                redirect: 'manual',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: body && JSON.stringify(body),
                signal: AbortSignal.timeout(timeoutMilliseconds),
            });

            return { status: response.status, headers: response.headers, text: await response.text() };
        } catch (error) {
            throw new StopError(`No answer from the Cloudflare API (${error.cause?.code ?? error.name}).`);
        }
    }

    /**
     * Reads all pages. `total` is the number that the API reports; the caller decides if the list is complete.
     */
    async function list(path, query) {
        const items = new Map();
        let total;

        for (let page = 1; ; page++) {
            const answer = await request('GET', path, { query: { ...query, page } });
            const knownItems = items.size;

            total = answer.result_info?.total_count;

            if (!Number.isInteger(total)) {
                throw new ApiError('The answer has no total_count, so the list may be incomplete.', 200);
            }

            readItems(answer).forEach((item) => items.set(item.id, item));

            if (items.size === total || items.size === knownItems) {
                return { items: [...items.values()], total };
            }
        }
    }

    return { request, list };
}

export function assertComplete({ items, total }) {
    if (items.length !== total) {
        throw new ApiError(`The list is incomplete: got ${items.length} of ${total}. Run the command again.`, 200);
    }

    return items;
}

function readItems({ result }) {
    const items = result ?? [];

    if (!Array.isArray(items) || items.some((item) => typeof item?.id !== 'string' || item.id === '')) {
        throw new ApiError('The answer is not a list.', 200);
    }

    return items;
}

function readAnswer(method, { status, text }) {
    if (status >= 300 && status < 400) {
        throw new ApiError(`HTTP ${status}: refused to follow a redirect.`, status);
    }

    const answer = parseJson(text);

    if (status < 200 || status >= 300 || !isSuccess(method, answer)) {
        throw new ApiError([`HTTP ${status}`, ...errorMessages(answer)].join(', '), status);
    }

    return answer;
}

/** For a deleted DNS record the API reference shows only `{ result: { id } }`, without `success`. */
function isSuccess(method, answer) {
    if (method === 'DELETE' && answer?.success === undefined) {
        return typeof answer?.result?.id === 'string';
    }

    return answer?.success === true;
}

function parseJson(text) {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function errorMessages(answer) {
    if (!Array.isArray(answer?.errors)) {
        return ['the answer is not from the Cloudflare API'];
    }

    return answer.errors.map((error) => `${error?.message} (${error?.code})`);
}

function waitSeconds({ headers }) {
    const seconds = headers.get('retry-after');

    return /^\d+$/.test(seconds ?? '') ? Number(seconds) : defaultWaitSeconds;
}
