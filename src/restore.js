import { readBackup } from './backup.js';
import { ApiError, StopError } from './errors.js';
import { normalizeName, writableFields } from './records.js';

// Cloudflare does not allow these next to a CNAME record with the same name.
const conflictingTypes = ['A', 'AAAA', 'CNAME', 'NS'];

export async function restore(client, { file }, print) {
    const entries = await readBackup(file);
    let restored = 0;
    let failed = 0;

    for (const { zone, record } of entries) {
        try {
            const outcome = await restoreRecord(client, zone, record);
            restored += outcome === 'restored' ? 1 : 0;
            print(`${record.name}: ${outcome}`);
        } catch (error) {
            if (!(error instanceof StopError)) {
                throw error;
            }

            if (!(error instanceof ApiError) || error.status === 429) {
                throw new StopError(describeStop(record, error, { restored, total: entries.length }));
            }

            failed++;
            print(`${record.name}: not restored, ${error.message}`);
        }
    }

    print(`Restored ${restored} of ${entries.length}.`);

    return failed === 0 ? 0 : 1;
}

/** The record can be there although the answer was lost, so the next run looks again. */
function describeStop({ name }, { message }, { restored, total }) {
    return `Stopped at ${name}: ${message} Restored ${restored} of ${total} before that. Run the command again, it skips the records that are back.`;
}

async function restoreRecord(client, zone, record) {
    const path = `/zones/${encodeURIComponent(zone.id)}/dns_records`;
    const { items } = await client.list(path, { name: record.name, per_page: 100 });
    const conflict = items.find(
        ({ name, type }) => normalizeName(name) === normalizeName(record.name) && conflictingTypes.includes(type),
    );

    if (conflict) {
        return `skipped, there is already a record of type ${conflict.type}`;
    }

    await client.request('POST', path, { body: newRecord(record) });

    return 'restored';
}

function newRecord(record) {
    const { comment, tags, settings, ...fields } = writableFields(record);

    // Not every plan accepts all of these, so send only what was in use.
    return {
        ...fields,
        ...(comment !== '' && { comment }),
        ...(tags.length > 0 && { tags }),
        ...(Object.keys(settings).length > 0 && { settings }),
    };
}
