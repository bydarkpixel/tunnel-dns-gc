import assert from 'node:assert/strict';
import { chmod, stat } from 'node:fs/promises';
import { test } from 'node:test';
import { failure, forbidden, withoutZone } from './support/fake-cloudflare.js';
import { createWorld, decisionFor, deletedTunnel, record, tunnel, uuid } from './support/world.js';

test('deletes only the stale records and writes a private backup first', async (context) => {
    const stale = record('pr-1.example.com', 1, {
        comment: 'made by CI',
        tags: ['team:web'],
        settings: { ipv4_only: true },
    });
    let backupsAtFirstDelete;
    const world = await createWorld(context, {
        tunnels: [deletedTunnel(1), tunnel(2)],
        records: [
            stale,
            record('*.preview.example.com', 1),
            record('dot.example.com', `${uuid(1)}.cfargotunnel.com.`),
            record('app.example.com', 2),
            record('unknown.example.com', 99),
            record('mail.example.com', 'mail.example.net'),
        ],
        intercept({ method }) {
            if (method === 'DELETE') {
                backupsAtFirstDelete ??= world.backups();
            }
        },
    });

    const { code, stdout } = await world.run('--delete');

    assert.equal(code, 0);
    assert.match(stdout, /Deleted 3 of 3\./);
    assert.deepEqual(world.api.names(), ['app.example.com', 'mail.example.com', 'unknown.example.com']);
    assert.equal((await backupsAtFirstDelete).length, 1);

    const { path, content } = await world.readOnlyBackup();

    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal(content.records.length, 3);
    assert.deepEqual(content.records[0].record, withoutZone(stale));
    assert.ok(stdout.includes('Backup: ') && stdout.includes('.json'));
});

test('compares tunnel IDs without upper and lower case', async (context) => {
    const deletedId = 'abcdef00-0000-4000-8000-00000000000a';
    const existingId = 'abcdef00-0000-4000-8000-00000000000b';
    const { api, run } = await createWorld(context, {
        tunnels: [deletedTunnel(1, { id: deletedId }), tunnel(2, { id: existingId.toUpperCase() })],
        records: [
            record('pr.example.com', `${deletedId.toUpperCase()}.CFARGOTUNNEL.COM`),
            record('app.example.com', `${existingId}.cfargotunnel.com`),
        ],
    });

    const { stdout } = await run('--delete');

    assert.equal(decisionFor(stdout, 'app.example.com'), 'keep: tunnel "tunnel-2" exists');
    assert.deepEqual(api.names(), ['app.example.com']);
});

test('deletes nothing when the backup cannot be written', { skip: process.getuid?.() === 0 }, async (context) => {
    const { api, directory, run } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: [record('pr.example.com', 1)],
    });
    await chmod(directory, 0o500);

    const { code, stderr } = await run('--delete');
    await chmod(directory, 0o700);

    assert.equal(code, 1);
    assert.match(stderr, /Cannot write the backup file .* Nothing was deleted\./);
    assert.equal(api.names().length, 1);
    assert.equal(api.requests('DELETE').length, 0);
});

test('--max stops before the first deletion', async (context) => {
    const { api, run, backups } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: [record('one.example.com', 1), record('two.example.com', 1)],
    });

    assert.match((await run('--max', '1')).stdout, /With --max 1 nothing would be deleted\./);

    const { code, stderr } = await run('--delete', '--max', '1');

    assert.equal(code, 1);
    assert.match(stderr, /More stale records than --max 1\. Nothing was deleted\./);
    assert.equal(api.names().length, 2);
    assert.deepEqual(await backups(), []);
    assert.equal((await run('--delete', '--max', '2')).code, 0);
    assert.deepEqual(api.names(), []);
});

test('keeps records that changed after they were listed', async (context) => {
    const changes = {
        'moved.example.com': { content: `${uuid(2)}.cfargotunnel.com` },
        'other-type.example.com': { type: 'A', content: '192.0.2.1' },
        'comment.example.com': { comment: 'keep me' },
        'proxied.example.com': { proxied: false },
    };
    const names = Object.keys(changes);
    const { api, run } = await createWorld(context, {
        tunnels: [deletedTunnel(1), tunnel(2)],
        records: [...names.map((name) => record(name, 1)), record('gone.example.com', 1), record('pr.example.com', 1)],
        intercept({ path }, state) {
            if (!path.includes('/dns_records/')) {
                return;
            }

            state.records = state.records
                .filter(({ name }) => name !== 'gone.example.com')
                .map((item) => ({ ...item, ...changes[item.name] }));
        },
    });

    const { code, stdout } = await run('--delete');

    assert.equal(code, 0);
    assert.equal(stdout.match(/kept, it has changed since it was listed/g).length, 4);
    assert.match(stdout, /gone\.example\.com: already gone/);
    assert.match(stdout, /Deleted 1 of 6\./);
    assert.deepEqual(api.names(), names.sort());
});

test('stops at the first failed deletion and can be run again', async (context) => {
    let broken = true;
    const { api, run, backups } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: ['a', 'b', 'c', 'd'].map((name) => record(`${name}.example.com`, 1)),
        intercept({ method }, state) {
            if (broken && method === 'DELETE' && state.records.length === 3) {
                return failure(500, 1000, 'Internal error');
            }
        },
    });

    const first = await run('--delete');

    assert.equal(first.code, 1);
    assert.match(first.stderr, /b\.example\.com: HTTP 500, Internal error \(1000\)/);
    assert.match(first.stderr, /Deleted 1 of 4, 2 after this one not touched\./);
    assert.deepEqual(api.names(), ['b.example.com', 'c.example.com', 'd.example.com']);

    broken = false;

    assert.equal((await run('--delete')).code, 0);
    assert.deepEqual(api.names(), []);
    assert.equal((await backups()).length, 2);
});

test('accepts the short answer to a deletion that the API reference shows', async (context) => {
    const { api, run } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: [record('a.example.com', 1), record('b.example.com', 1)],
        intercept({ method, path }, state) {
            if (method !== 'DELETE') {
                return undefined;
            }

            const id = path.split('/').at(-1);
            state.records = state.records.filter((item) => item.id !== id);

            return { status: 200, body: { result: { id } } };
        },
    });

    const { code, stderr } = await run('--delete');

    assert.equal(code, 0, stderr);
    assert.deepEqual(api.names(), []);
});

test('names the missing permission when the token can only read DNS', async (context) => {
    const { api, run } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: [record('pr.example.com', 1)],
        intercept: ({ method }) => (method === 'DELETE' ? forbidden : undefined),
    });

    const { code, stderr } = await run('--delete');

    assert.equal(code, 1);
    assert.match(stderr, /needs the permission "Zone > DNS > Edit"/);
    assert.equal(api.names().length, 1);
});
