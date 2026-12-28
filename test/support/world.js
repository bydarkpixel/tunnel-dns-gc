import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeCloudflare, token } from './fake-cloudflare.js';

const cli = fileURLToPath(new URL('../../src/cli.js', import.meta.url));

export const account = { id: 'a'.repeat(32), name: 'Example Ltd' };
export const otherAccount = { id: 'b'.repeat(32), name: 'Second Ltd' };
export const zone = { id: '1'.repeat(32), name: 'example.com', account };

export function uuid(number) {
    return `00000000-0000-4000-8000-${number.toString(16).padStart(12, '0')}`;
}

export function tunnel(number, fields = {}) {
    return {
        id: uuid(number),
        account_tag: account.id,
        name: `tunnel-${number}`,
        status: 'healthy',
        deleted_at: null,
        ...fields,
    };
}

export function deletedTunnel(number, fields = {}) {
    return tunnel(number, { status: 'down', deleted_at: '2026-11-03T10:00:00.123456Z', ...fields });
}

let lastRecord = 0;

export function record(name, target, fields = {}) {
    return {
        id: `record-${++lastRecord}`,
        zone_id: zone.id,
        type: 'CNAME',
        name,
        content: typeof target === 'number' ? `${uuid(target)}.cfargotunnel.com` : target,
        ttl: 1,
        proxied: true,
        proxiable: true,
        comment: null,
        tags: [],
        settings: {},
        created_on: '2026-10-01T10:00:00Z',
        modified_on: '2026-10-01T10:00:00Z',
        ...fields,
    };
}

/** Starts a fake API and gives a function that runs the real command in an empty directory. */
export async function createWorld(context, definition = {}) {
    const api = await startFakeCloudflare({ accounts: [account], zones: [zone], ...definition });
    const directory = await mkdtemp(join(tmpdir(), 'tunnel-dns-gc-test-'));

    context.after(async () => {
        await api.stop();
        await rm(directory, { recursive: true, force: true });
    });

    async function run(...args) {
        return runCommand(args, directory, {
            CLOUDFLARE_API_TOKEN: token,
            TUNNEL_DNS_GC_TEST_PORT: String(api.port),
        });
    }

    async function backups() {
        const names = (await readdir(directory)).filter((name) => name.startsWith('tunnel-dns-gc-backup-')).sort();
        return names.map((name) => join(directory, name));
    }

    async function readOnlyBackup() {
        const [path, ...others] = await backups();

        if (!path || others.length > 0) {
            throw new Error('Expected one backup file.');
        }

        return { path, content: JSON.parse(await readFile(path, 'utf8')) };
    }

    return { api, directory, run, backups, readOnlyBackup };
}

export function runCommand(args, directory, environment) {
    const { PATH } = process.env;

    return new Promise((resolve) => {
        execFile(
            process.execPath,
            [cli, ...args],
            { cwd: directory, env: { PATH, ...environment } },
            (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
        );
    });
}

/** The decision and the reason that the table shows for a record. */
export function decisionFor(stdout, name) {
    const line = stdout.split('\n').find((candidate) => candidate.split(/ {2,}/)[1] === name);
    const [, , , decision, reason] = line?.split(/ {2,}/) ?? [];

    return line && `${decision}: ${reason}`;
}
