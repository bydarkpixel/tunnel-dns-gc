import { matchesPattern, tunnelIdOf } from './records.js';

/** Adds a decision to each record. Only a tunnel that is known as deleted leads to "delete". */
export function decide({ entries, tunnels }, keepPatterns) {
    const existingTunnels = byId(tunnels.filter((tunnel) => tunnel.exists));
    const deletedTunnels = byId(tunnels.filter((tunnel) => !tunnel.exists));

    return entries.map((entry) => {
        const tunnelId = tunnelIdOf(entry.record);
        const existingTunnel = existingTunnels.get(tunnelId);
        const deletedTunnel = deletedTunnels.get(tunnelId);
        const pattern = keepPatterns.find((candidate) => matchesPattern(entry.record.name, candidate));

        function keep(reason) {
            return { ...entry, tunnelId, stale: false, reason };
        }

        if (!tunnelId) {
            return keep('the target has no valid tunnel ID');
        }

        if (existingTunnel) {
            return keep(`tunnel "${existingTunnel.name}" exists${connectionNote(existingTunnel)}`);
        }

        if (!deletedTunnel) {
            return keep('unknown tunnel, no readable account has it');
        }

        if (pattern !== undefined) {
            return keep(`matches --keep ${pattern}`);
        }

        const day = new Date(deletedTunnel.deleted_at).toISOString().slice(0, 10);

        return { ...entry, tunnelId, stale: true, reason: `tunnel "${deletedTunnel.name}" was deleted on ${day}` };
    });
}

function byId(tunnels) {
    return new Map(tunnels.map((tunnel) => [tunnel.id.toLowerCase(), tunnel]));
}

function connectionNote({ status }) {
    return ['inactive', 'down'].includes(status) ? ', but is not connected' : '';
}
