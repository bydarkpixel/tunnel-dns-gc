import { assertComplete } from './cloudflare.js';
import { ApiError, StopError } from './errors.js';
import { normalizeName, pointsToTunnelDomain } from './records.js';

/** Reads everything the decisions need, or throws. A partial inventory is never returned. */
export async function readInventory(client, zoneNames) {
    const problems = [];

    async function attempt(what, permission, action) {
        try {
            return await action();
        } catch (error) {
            const message = `Cannot read ${what}: ${error.message}`;

            // Go on after a refusal, so that the user sees all missing permissions at once.
            if (error instanceof ApiError && [401, 403].includes(error.status)) {
                problems.push(`${message}\n  The token is not valid or it needs the permission "${permission}".`);
                return [];
            }

            throw error instanceof StopError ? new StopError(message) : error;
        }
    }

    const allZones = await attempt('the zones', 'Zone > Zone > Read', () => listZones(client));
    const listedAccounts = await attempt('the accounts', 'Account > Account Settings > Read', () =>
        listAccounts(client),
    );

    stopOn(problems);

    const zones = selectZones(allZones, zoneNames);
    // The API may leave out accounts, but each zone names its own.
    const accounts = [
        ...new Map([...allZones.map((zone) => zone.account), ...listedAccounts].map((item) => [item.id, item])),
    ].map(([, account]) => account);

    const entries = [];
    const tunnels = [];

    for (const zone of zones) {
        const records = await attempt(`the DNS records of ${zone.name}`, 'Zone > DNS > Read (Edit to delete)', () =>
            listRecords(client, zone),
        );
        entries.push(...records.filter(pointsToTunnelDomain).map((record) => ({ zone, record })));
    }

    for (const account of accounts) {
        const name = `the tunnels of the account "${account.name}" (${account.id})`;
        tunnels.push(
            ...(await attempt(name, 'Account > Cloudflare Tunnel > Read', () => listTunnels(client, account))),
        );
    }

    stopOn(problems);

    return { zones, accounts, entries, tunnels };
}

function stopOn(problems) {
    if (problems.length > 0) {
        throw new StopError(problems.join('\n'));
    }
}

async function listZones(client) {
    const zones = assertComplete(await client.list('/zones', { per_page: 50, order: 'name' }));

    if (zones.length === 0) {
        throw new ApiError('the token sees no zones', 403);
    }

    if (zones.some((zone) => !zone.account?.id)) {
        throw new ApiError('a zone has no account', 200);
    }

    return zones;
}

async function listAccounts(client) {
    return assertComplete(await client.list('/accounts', { per_page: 50 }));
}

async function listRecords(client, zone) {
    // Without a filter total_count has one clear meaning, so a missing page cannot go unnoticed.
    const path = `/zones/${encodeURIComponent(zone.id)}/dns_records`;

    return assertComplete(await client.list(path, { per_page: 1000, order: 'name' }));
}

async function listTunnels(client, account) {
    // Since December 2025 one call returns either the existing or the deleted tunnels.
    const path = `/accounts/${encodeURIComponent(account.id)}/cfd_tunnel`;
    const existing = await client.list(path, { per_page: 1000, is_deleted: false });
    const deleted = await client.list(path, { per_page: 1000, is_deleted: true });
    const sum = existing.items.length + deleted.items.length;

    // The docs define total_count as "without any search parameters", so it may also count the other list.
    [existing, deleted].filter(({ total }) => total !== sum).forEach(assertComplete);

    return [
        ...existing.items.map((tunnel) => ({ ...tunnel, exists: true })),
        // Without a real date the tunnel is not proven to be deleted.
        ...deleted.items.map((tunnel) => ({ ...tunnel, exists: !(Date.parse(tunnel.deleted_at) > 0) })),
    ];
}

function selectZones(zones, names) {
    const wantedNames = [...new Set(names.map(normalizeName))];
    const missingNames = wantedNames.filter((name) => !zones.some((zone) => normalizeName(zone.name) === name));

    if (missingNames.length > 0) {
        throw new StopError(`The token cannot see this zone: ${missingNames.join(', ')}.`);
    }

    return wantedNames.length === 0 ? zones : zones.filter((zone) => wantedNames.includes(normalizeName(zone.name)));
}
