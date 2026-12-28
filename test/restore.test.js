import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { failure } from './support/fake-cloudflare.js';
import { createWorld, deletedTunnel, record, uuid, zone } from './support/world.js';

test('restores the records exactly and skips names that are in use again', async (context) => {
    const full = record('*.full.example.com', 1, {
        comment: 'made by CI',
        tags: ['team:web', 'env:test'],
        settings: { ipv4_only: true },
    });
    const { api, run, readOnlyBackup } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: [
            full,
            record('plain.example.com', 1, { proxied: false, ttl: 300 }),
            record('reused.example.com', 1),
            record('text.example.com', 1),
        ],
    });

    await run('--delete');
    assert.deepEqual(api.names(), []);

    const { path } = await readOnlyBackup();
    api.state.records.push(record('reused.example.com', '192.0.2.1', { type: 'A' }));

    const { code, stdout } = await run('restore', path);

    assert.equal(code, 0);
    assert.match(stdout, /reused\.example\.com: skipped, there is already a record of type A/);
    assert.match(stdout, /Restored 3 of 4\./);
    assert.deepEqual(
        api.requests('POST').map(({ body }) => body),
        [
            {
                type: 'CNAME',
                name: '*.full.example.com',
                content: `${uuid(1)}.cfargotunnel.com`,
                ttl: 1,
                proxied: true,
                comment: 'made by CI',
                tags: ['env:test', 'team:web'],
                settings: { ipv4_only: true },
            },
            {
                type: 'CNAME',
                name: 'plain.example.com',
                content: `${uuid(1)}.cfargotunnel.com`,
                ttl: 300,
                proxied: false,
            },
            {
                type: 'CNAME',
                name: 'text.example.com',
                content: `${uuid(1)}.cfargotunnel.com`,
                ttl: 1,
                proxied: true,
            },
        ],
    );
    assert.ok(api.state.records.every((item) => item.zone_id === zone.id));

    assert.match((await run('restore', path)).stdout, /Restored 0 of 4\./);
    assert.equal(api.names().length, 4);
});

test('continues after a refused record and gives exit code 1', async (context) => {
    const { api, run, readOnlyBackup } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: [record('a.example.com', 1), record('b.example.com', 1)],
        intercept: ({ method, body }) =>
            method === 'POST' && body.name === 'a.example.com' ? failure(400, 9300, 'Tag quota exceeded') : undefined,
    });

    await run('--delete');
    const { code, stdout } = await run('restore', (await readOnlyBackup()).path);

    assert.equal(code, 1);
    assert.match(stdout, /a\.example\.com: not restored, HTTP 400, Tag quota exceeded \(9300\)/);
    assert.deepEqual(api.names(), ['b.example.com']);
});

test('says where it stopped when the connection is lost, and the next run does the rest', async (context) => {
    let isOffline = true;
    const { api, run, readOnlyBackup } = await createWorld(context, {
        tunnels: [deletedTunnel(1)],
        records: ['a', 'b', 'c'].map((name) => record(`${name}.example.com`, 1)),
        intercept: ({ method, body }) => {
            if (isOffline && method === 'POST' && body.name === 'b.example.com') {
                api.dropConnections();
            }
        },
    });

    await run('--delete');
    const { path } = await readOnlyBackup();
    const { code, stderr } = await run('restore', path);

    assert.equal(code, 1);
    assert.match(
        stderr,
        /Stopped at b\.example\.com: No answer from the Cloudflare API .*Restored 1 of 3 before that\./,
    );

    isOffline = false;

    assert.equal((await run('restore', path)).code, 0);
    assert.deepEqual(api.names(), ['a.example.com', 'b.example.com', 'c.example.com']);
});

test('refuses files that are not a backup', async (context) => {
    const { api, directory, run } = await createWorld(context);
    const path = join(directory, 'file.json');
    const entry = {
        zone: { id: zone.id, name: zone.name },
        record: record('x.example.com', '192.0.2.1', { type: 'A' }),
    };

    for (const content of ['', '[]', '{"version":1}', JSON.stringify({ version: 1, records: [entry] })]) {
        await writeFile(path, content);
        const { code, stderr } = await run('restore', path);
        assert.equal(code, 1);
        assert.match(stderr, /is not a backup file/);
    }

    assert.match((await run('restore', join(directory, 'missing.json'))).stderr, /Cannot read .*ENOENT/);
    assert.equal(api.state.requests.length, 0);
});
