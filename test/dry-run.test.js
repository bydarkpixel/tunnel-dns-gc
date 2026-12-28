import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    account,
    createWorld,
    decisionFor,
    deletedTunnel,
    otherAccount,
    record,
    tunnel,
    uuid,
    zone,
} from './support/world.js';

test('changes nothing without --delete and gives a reason for each record', async (context) => {
    const { api, run, backups } = await createWorld(context, {
        tunnels: [tunnel(1), tunnel(2, { status: 'down' }), tunnel(3, { status: 'inactive' }), deletedTunnel(4)],
        records: [
            record('app.example.com', 1),
            record('sleeping.example.com', 2),
            record('new.example.com', 3),
            record('pr-4.example.com', 4),
            record('foreign.example.com', 99),
            record('odd.example.com', 'not-a-uuid.cfargotunnel.com'),
        ],
    });

    const { code, stdout } = await run();

    assert.equal(code, 0);
    assert.equal(decisionFor(stdout, 'app.example.com'), 'keep: tunnel "tunnel-1" exists');
    assert.equal(decisionFor(stdout, 'sleeping.example.com'), 'keep: tunnel "tunnel-2" exists, but is not connected');
    assert.equal(decisionFor(stdout, 'new.example.com'), 'keep: tunnel "tunnel-3" exists, but is not connected');
    assert.equal(decisionFor(stdout, 'pr-4.example.com'), 'delete: tunnel "tunnel-4" was deleted on 2026-11-03');
    assert.equal(decisionFor(stdout, 'foreign.example.com'), 'keep: unknown tunnel, no readable account has it');
    assert.equal(decisionFor(stdout, 'odd.example.com'), 'keep: the target has no valid tunnel ID');
    assert.match(stdout, /1 stale record, 5 kept\./);
    assert.match(stdout, /Dry run/);
    assert.equal(api.names().length, 6);
    assert.ok(api.state.requests.every((request) => request.method === 'GET'));
    assert.deepEqual(await backups(), []);
});

test('ignores everything that is not a CNAME to a tunnel', async (context) => {
    const { run } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: [
            record('a.example.com', '192.0.2.1', { type: 'A' }),
            record('text.example.com', 1, { type: 'TXT' }),
            record('service.example.com', 1, { type: 'HTTPS' }),
            record('pages.example.com', 'project.pages.dev'),
            record('trap.example.com', `${uuid(1)}.cfargotunnel.com.example.net`),
            record('trap2.example.com', `${uuid(1)}.notcfargotunnel.com`),
        ],
    });

    const { code, stdout } = await run('--delete');

    assert.equal(code, 0);
    assert.match(stdout, /No DNS record points to a Cloudflare Tunnel\./);
});

test('--check gives exit code 3 only for stale records', async (context) => {
    const { api, run } = await createWorld(context, {
        tunnels: [tunnel(1), deletedTunnel(2)],
        records: [record('app.example.com', 1), record('pr.example.com', 2)],
    });

    assert.equal((await run('--check')).code, 3);
    assert.equal((await run()).code, 0);
    assert.equal(api.names().length, 2);
    assert.equal((await run('--check', '--keep', 'pr.example.com')).code, 0);
});

test('reads more than 50 zones and more than one page of records and tunnels', async (context) => {
    const zones = Array.from({ length: 120 }, (_, index) => ({
        id: `zone-${index}`,
        name: `site-${index}.example`,
        account,
    }));
    const { run, api } = await createWorld(context, {
        zones,
        maxPageSize: 50,
        tunnels: [
            ...Array.from({ length: 130 }, (_, index) => tunnel(index)),
            ...Array.from({ length: 230 }, (_, index) => deletedTunnel(1000 + index)),
        ],
        records: Array.from({ length: 230 }, (_, index) =>
            record(`r${index}.site-119.example`, index % 2 ? 1000 + index : index % 130, { zone_id: 'zone-119' }),
        ),
    });

    const { code, stdout } = await run('--delete');

    assert.equal(code, 0);
    assert.match(stdout, /Checked 120 zones and 1 account\./);
    assert.match(stdout, /Deleted 115 of 115\./);
    assert.equal(api.names().length, 115);
    assert.ok(api.state.records.every(({ content }) => Number.parseInt(content.slice(24, 36), 16) < 130));
});

test('works when total_count ignores the filter, as the API docs describe it', async (context) => {
    const { run } = await createWorld(context, {
        countWithoutFilters: true,
        tunnels: [tunnel(1), tunnel(2), deletedTunnel(3)],
        records: [record('app.example.com', 1), record('pr.example.com', 3)],
    });

    const { code, stdout } = await run();

    assert.equal(code, 0);
    assert.match(stdout, /1 stale record, 1 kept\./);
});

test('looks for the tunnel in all accounts', async (context) => {
    const definition = {
        accounts: [account, otherAccount],
        tunnels: [
            deletedTunnel(1),
            tunnel(1, { account_tag: otherAccount.id, name: 'alive-there' }),
            tunnel(2, { account_tag: otherAccount.id }),
            deletedTunnel(3, { account_tag: otherAccount.id }),
        ],
        records: [record('both.example.com', 1), record('there.example.com', 2), record('gone.example.com', 3)],
    };
    const { run, api } = await createWorld(context, definition);

    const { stdout } = await run('--delete');

    assert.match(stdout, /Checked 1 zone and 2 accounts\./);
    assert.equal(decisionFor(stdout, 'both.example.com'), 'keep: tunnel "alive-there" exists');
    assert.deepEqual(api.names(), ['both.example.com', 'there.example.com']);
});

test('uses the accounts of the zones when the account list leaves them out', async (context) => {
    const { run } = await createWorld(context, {
        accounts: [account, otherAccount],
        listedAccounts: [],
        zones: [zone, { id: 'second', name: 'example.net', account: otherAccount }],
        tunnels: [deletedTunnel(1), tunnel(1, { account_tag: otherAccount.id })],
        records: [record('app.example.com', 1)],
    });

    // The account of a zone that was not selected still counts.
    const { stdout } = await run('--zone', 'example.com');

    assert.match(stdout, /Checked 1 zone and 2 accounts\./);
    assert.match(stdout, /0 stale records, 1 kept\./);
});

test('keeps a tunnel that is in the deleted list without a real date', async (context) => {
    for (const deletedAt of ['', '0001-01-01T00:00:00Z', undefined]) {
        const { run } = await createWorld(context, {
            tunnels: [deletedTunnel(1, { deleted_at: deletedAt })],
            records: [record('app.example.com', 1)],
        });

        const { code, stdout } = await run('--delete');

        assert.equal(code, 0);
        assert.match(stdout, /0 stale records, 1 kept\./);
    }
});

test('--zone limits the run and accepts IDN in both forms', async (context) => {
    const idnZone = { id: 'idn', name: 'xn--bcher-kva.example', account };
    const { run, api } = await createWorld(context, {
        zones: [zone, idnZone, { id: 'third', name: 'example.org', account }],
        tunnels: [deletedTunnel(1)],
        records: [
            record('pr.example.com', 1),
            record('pr.xn--bcher-kva.example', 1, { zone_id: 'idn' }),
            record('pr.example.org', 1, { zone_id: 'third' }),
        ],
    });

    const { stdout } = await run('--zone', 'BÜCHER.example', '--zone', 'example.org.', '--delete');

    assert.match(stdout, /Checked 2 zones/);
    assert.deepEqual(api.names(), ['pr.example.com']);

    const wrong = await run('--zone', 'exmaple.com', '--delete');

    assert.equal(wrong.code, 1);
    assert.match(wrong.stderr, /cannot see this zone: exmaple\.com/);
    assert.deepEqual(api.names(), ['pr.example.com']);
});

test('--keep protects names, also wildcard records and IDN', async (context) => {
    const { run, api } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: [
            record('Static.example.com', 1),
            record('*.preview.example.com', 1),
            record('grün.example.com', 1),
            record('xn--mnchen-3ya.example.com', 1),
            record('pr-1.example.com', 1),
            record('pr-1xexample.com', 1),
        ],
    });

    const { stdout } = await run(
        '--delete',
        ...['static.example.com', '*.preview.example.com', 'xn--gr*.example.com', 'MÜN*', 'pr-*.example.com'].flatMap(
            (pattern) => ['--keep', pattern],
        ),
    );

    assert.equal(decisionFor(stdout, '*.preview.example.com'), 'keep: matches --keep *.preview.example.com');
    assert.equal(stdout.match(/ keep /g).length, 5);
    assert.ok(!api.names().includes('pr-1xexample.com'));
    assert.equal(api.names().length, 5);
});

test('removes control characters from names', async (context) => {
    const { run } = await createWorld(context, {
        tunnels: [deletedTunnel(1, { name: 'bad\u001b[2J\n::error::name' })],
        records: [record('pr.example.com', 1)],
    });

    const { stdout } = await run();

    assert.ok(!stdout.includes('\u001b'));
    assert.match(stdout, /"bad\?\[2J\?::error::name"/);
});
