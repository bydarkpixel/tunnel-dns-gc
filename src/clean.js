import { isDeepStrictEqual } from 'node:util';
import { writeBackup } from './backup.js';
import { decide } from './decide.js';
import { ApiError, StopError } from './errors.js';
import { readInventory } from './inventory.js';
import { writableFields } from './records.js';
import { count, table } from './text.js';

export async function clean(client, options, print) {
    const inventory = await readInventory(client, options.zone);
    const decisions = decide(inventory, options.keep);
    const stale = decisions.filter((decision) => decision.stale);

    print(`Checked ${count(inventory.zones.length, 'zone')} and ${count(inventory.accounts.length, 'account')}.`);

    if (decisions.length === 0) {
        print('No DNS record points to a Cloudflare Tunnel.');
        return 0;
    }

    print(`\n${decisionTable(decisions)}\n`);
    print(`${count(stale.length, 'stale record')}, ${decisions.length - stale.length} kept.`);

    if (stale.length === 0) {
        return 0;
    }

    if (!options.delete) {
        return reportDryRun(stale, options, print);
    }

    if (stale.length > options.max) {
        throw new StopError(`More stale records than --max ${options.max}. Nothing was deleted.`);
    }

    await deleteRecords(client, stale, print);

    return 0;
}

function decisionTable(decisions) {
    return table([
        ['ZONE', 'RECORD', 'TUNNEL', 'DECISION', 'REASON'],
        ...decisions.map(({ zone, record, tunnelId, stale, reason }) => [
            zone.name,
            record.name,
            tunnelId ?? record.content,
            stale ? 'delete' : 'keep',
            reason,
        ]),
    ]);
}

function reportDryRun(stale, options, print) {
    print('Dry run: nothing was changed. Use --delete to delete the stale records.');
    print('First check that no Worker route or redirect rule still uses these names.');

    if (stale.length > options.max) {
        print(`With --max ${options.max} nothing would be deleted.`);
    }

    return options.check ? 3 : 0;
}

async function deleteRecords(client, stale, print) {
    print(`Backup: ${await writeBackup(stale)}`);

    let deleted = 0;

    for (const [index, decision] of stale.entries()) {
        const { name } = decision.record;

        try {
            const outcome = await deleteRecord(client, decision);
            deleted += outcome === 'deleted' ? 1 : 0;
            print(`${name}: ${outcome}`);
        } catch (error) {
            if (!(error instanceof StopError)) {
                throw error;
            }

            const untouched = stale.length - index - 1;
            throw new StopError(
                `${name}: ${error.message}\nStopped. Deleted ${deleted} of ${stale.length}, ` +
                    `${untouched} after this one not touched.`,
            );
        }
    }

    print(`Deleted ${deleted} of ${stale.length}.`);
}

async function deleteRecord(client, { zone, record }) {
    const path = `/zones/${encodeURIComponent(zone.id)}/dns_records/${encodeURIComponent(record.id)}`;
    const current = await unlessGone(() => client.request('GET', path));

    if (!current) {
        return 'already gone';
    }

    if (!isDeepStrictEqual(writableFields(current.result ?? {}), writableFields(record))) {
        return 'kept, it has changed since it was listed';
    }

    const answer = await unlessGone(() => sendDelete(client, path));

    return answer ? 'deleted' : 'already gone';
}

async function sendDelete(client, path) {
    try {
        return await client.request('DELETE', path);
    } catch (error) {
        if (!(error instanceof ApiError)) {
            throw new StopError(`${error.message} This record may be deleted or not.`);
        }

        if ([401, 403].includes(error.status)) {
            throw new StopError(`${error.message}\n  The token needs the permission "Zone > DNS > Edit".`);
        }

        throw error;
    }
}

async function unlessGone(action) {
    try {
        return await action();
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            return null;
        }

        throw error;
    }
}
