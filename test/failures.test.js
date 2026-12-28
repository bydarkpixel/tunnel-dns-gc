import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { failure, forbidden, token } from './support/fake-cloudflare.js';
import {
    account,
    createWorld,
    deletedTunnel,
    otherAccount,
    record,
    runCommand,
    tunnel,
    zone,
} from './support/world.js';

const secondZone = { id: '2'.repeat(32), name: 'example.net', account: otherAccount };

function staleWorld(context, definition) {
    return createWorld(context, {
        accounts: [account, otherAccount],
        zones: [zone, secondZone],
        tunnels: [deletedTunnel(1), tunnel(2)],
        records: [record('pr.example.com', 1), record('app.example.com', 2)],
        ...definition,
    });
}

async function assertNothingDeleted({ api, run, backups }, message) {
    const { code, stdout, stderr } = await run('--delete');

    assert.equal(code, 1);
    assert.match(stderr, message);
    assert.equal(stdout, '');
    assert.equal(api.requests('DELETE').length, 0);
    assert.deepEqual(await backups(), []);

    return stderr;
}

test('deletes nothing when a permission is missing, and names all of them', async (context) => {
    const world = await staleWorld(context, {
        intercept({ path }) {
            const refused = [`/zones/${secondZone.id}/dns_records`, `/accounts/${otherAccount.id}/cfd_tunnel`];
            return refused.includes(path) ? forbidden : undefined;
        },
    });

    const stderr = await assertNothingDeleted(world, /Cannot read the DNS records of example\.net: HTTP 403/);

    assert.match(stderr, /"Zone > DNS > Read \(Edit to delete\)"/);
    assert.match(stderr, /Cannot read the tunnels of the account "Second Ltd" \(b{32}\)/);
    assert.match(stderr, /"Account > Cloudflare Tunnel > Read"/);
});

test('deletes nothing when zones or accounts cannot be listed', async (context) => {
    const noZones = await staleWorld(context, { zones: [] });
    await assertNothingDeleted(noZones, /the token sees no zones[\s\S]*"Zone > Zone > Read"/);

    const noAccounts = await staleWorld(context, {
        intercept: ({ path }) => (path === '/accounts' ? forbidden : undefined),
    });
    await assertNothingDeleted(noAccounts, /Cannot read the accounts[\s\S]*"Account > Account Settings > Read"/);
});

test('deletes nothing when any list fails or is incomplete', async (context) => {
    const paths = [
        '/zones',
        '/accounts',
        `/zones/${secondZone.id}/dns_records`,
        `/accounts/${otherAccount.id}/cfd_tunnel`,
    ];
    const envelope = { success: true, errors: [], messages: [], result: [] };
    const answers = [
        [failure(500, 1000, 'Internal error'), /HTTP 500, Internal error/],
        [{ status: 200, body: '<html>maintenance</html>' }, /the answer is not from the Cloudflare API/],
        [{ status: 200, body: { ...envelope, success: false } }, /HTTP 200/],
        [{ status: 200, body: envelope }, /no total_count/],
        [{ status: 200, body: { ...envelope, result_info: { total_count: 7 } } }, /incomplete: got 0 of 7/],
        [{ status: 200, body: { ...envelope, result: {}, result_info: { total_count: 1 } } }, /not a list/],
    ];

    for (const refusedPath of paths) {
        for (const [answer, message] of answers) {
            const world = await staleWorld(context, {
                intercept: ({ path }) => (path === refusedPath ? answer : undefined),
            });
            await assertNothingDeleted(world, message);
        }
    }
});

test('notices a server that repeats the first page', async (context) => {
    const world = await staleWorld(context, {
        maxPageSize: 1,
        intercept(request) {
            if (request.path === `/zones/${zone.id}/dns_records`) {
                request.query.page = 1;
            }
        },
    });

    await assertNothingDeleted(world, /example\.com: The list is incomplete: got 1 of 2/);
});

test('waits after a 429 and continues, also while deleting', async (context) => {
    const limited = new Set();
    const { api, run } = await staleWorld(context, {
        intercept({ method, path }) {
            if (!limited.has(method + path) && (method === 'DELETE' || path === '/zones')) {
                limited.add(method + path);
                return failure(429, 971, 'Rate limited', { 'Retry-After': '1' });
            }
        },
    });

    const { code, stderr } = await run('--delete');

    assert.equal(code, 0);
    assert.equal(stderr.match(/Too many requests, waiting 1 s\./g).length, 2);
    assert.deepEqual(api.names(), ['app.example.com']);
});

test('gives up after three retries or a very long Retry-After', async (context) => {
    const limitedBy = (seconds) => ({
        intercept: ({ path }) =>
            path.endsWith('/cfd_tunnel') ? failure(429, 971, 'Rate limited', { 'Retry-After': seconds }) : undefined,
    });

    const patient = await staleWorld(context, limitedBy('0'));
    await assertNothingDeleted(patient, /still limits the number of requests/);
    assert.equal(patient.api.state.requests.filter(({ path }) => path.endsWith('/cfd_tunnel')).length, 4);

    const endless = await staleWorld(context, limitedBy('86400'));
    await assertNothingDeleted(endless, /still limits the number of requests/);
    assert.equal(endless.api.state.requests.filter(({ path }) => path.endsWith('/cfd_tunnel')).length, 1);
});

test('does not send the token to the target of a redirect', async (context) => {
    let visits = 0;
    const target = createServer((request, response) => {
        visits++;
        response.end();
    });
    await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
    context.after(() => target.close());

    const world = await staleWorld(context, {
        intercept: () => ({
            status: 307,
            headers: { Location: `http://127.0.0.1:${target.address().port}/` },
            body: '',
        }),
    });

    await assertNothingDeleted(world, /HTTP 307: refused to follow a redirect/);
    assert.equal(visits, 0);
});

test('never prints the token', async (context) => {
    const world = await staleWorld(context, {
        intercept: ({ authorization }) => failure(400, 6003, `Invalid request headers: ${authorization}`),
    });

    const stderr = await assertNothingDeleted(world, /Bearer \*\*\*/);
    assert.ok(!stderr.includes(token));

    const broken = 'secret\nvalue';
    const { code, stdout, stderr: usage } = await runCommand([], tmpdir(), { CLOUDFLARE_API_TOKEN: broken });

    assert.equal(code, 2);
    assert.ok(!`${stdout}${usage}`.includes('secret'));
});

test('reports a lost connection during a deletion as unclear', async (context) => {
    const world = await staleWorld(context, {
        intercept({ method }) {
            if (method === 'DELETE') {
                world.api.dropConnections();
            }
        },
    });

    const { code, stderr } = await world.run('--delete');

    assert.equal(code, 1);
    assert.match(stderr, /pr\.example\.com: No answer from the Cloudflare API .* may be deleted or not/);
});

test('refuses wrong usage before the first request', async (context) => {
    const { api, run } = await staleWorld(context);
    const wrong = [
        ['--delete', '--check'],
        ['--delet'],
        ['--zone', '', '--delete'],
        ['--keep', ' '],
        ['--max', '-1'],
        ['--max=ten', '--delete'],
        ['remove'],
        ['restore'],
        ['restore', 'file.json', '--delete'],
    ];

    for (const args of wrong) {
        const { code, stderr } = await run(...args);
        assert.equal(code, 2, args.join(' '));
        assert.match(stderr, /--help/);
    }

    assert.equal(api.state.requests.length, 0);
});

test('needs a token and accepts only a port for the test API', async () => {
    const withoutToken = await runCommand([], tmpdir(), {});
    assert.equal(withoutToken.code, 2);
    assert.match(withoutToken.stderr, /CLOUDFLARE_API_TOKEN/);

    for (const port of ['', '80@example.com', '1/../', 'example.com']) {
        const { code } = await runCommand([], tmpdir(), {
            CLOUDFLARE_API_TOKEN: token,
            TUNNEL_DNS_GC_TEST_PORT: port,
        });
        assert.equal(code, 2);
    }
});

test('shows the help and the version without a token', async () => {
    const helpText = await runCommand(['--help'], tmpdir(), {});
    assert.equal(helpText.code, 0);
    assert.match(helpText.stdout, /Exit codes:/);

    const version = await runCommand(['--version'], tmpdir(), {});
    assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/);
});
