import { open, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { StopError } from './errors.js';
import { tunnelIdOf } from './records.js';

/** Returns the path of a new file. An existing file is never overwritten. */
export async function writeBackup(decisions) {
    const createdAt = new Date().toISOString();
    const path = resolve(`tunnel-dns-gc-backup-${createdAt.replace(/[-:.]/g, '')}.json`);
    const records = decisions.map(({ zone, record }) => ({ zone: { id: zone.id, name: zone.name }, record }));

    try {
        const file = await open(path, 'wx', 0o600);

        try {
            await file.writeFile(`${JSON.stringify({ version: 1, createdAt, records }, null, 2)}\n`);
            await file.sync();
        } finally {
            await file.close();
        }
    } catch (error) {
        throw new StopError(`Cannot write the backup file ${path} (${error.code}). Nothing was deleted.`);
    }

    return path;
}

export async function readBackup(path) {
    const backup = parse(await read(path));

    if (backup?.version !== 1 || !Array.isArray(backup.records) || !backup.records.every(isValidEntry)) {
        throw new StopError(`${path} is not a backup file of tunnel-dns-gc.`);
    }

    return backup.records;
}

async function read(path) {
    try {
        return await readFile(path, 'utf8');
    } catch (error) {
        throw new StopError(`Cannot read ${path} (${error.code}).`);
    }
}

function parse(text) {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function isValidEntry(entry) {
    return (
        typeof entry?.zone?.id === 'string' &&
        typeof entry.zone.name === 'string' &&
        typeof entry.record?.name === 'string' &&
        tunnelIdOf(entry.record) !== undefined
    );
}
