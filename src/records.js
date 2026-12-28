import { domainToASCII, domainToUnicode } from 'node:url';

const tunnelTarget = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.cfargotunnel\.com\.?$/i;

export function pointsToTunnelDomain(record) {
    return record.type === 'CNAME' && /\.cfargotunnel\.com\.?$/i.test(record.content);
}

/** The tunnel ID in lower case, or undefined if the record does not point to a tunnel. */
export function tunnelIdOf(record) {
    return record.type === 'CNAME' ? tunnelTarget.exec(record.content)?.[1].toLowerCase() : undefined;
}

/** The fields that Cloudflare accepts for a new CNAME record, always in the same form. */
export function writableFields(record) {
    return {
        type: record.type,
        name: record.name,
        content: record.content,
        ttl: record.ttl ?? 1,
        proxied: record.proxied ?? false,
        comment: record.comment ?? '',
        tags: [...(record.tags ?? [])].sort(),
        settings: record.settings ?? {},
    };
}

/** Lower case and Punycode, without the dot at the end. */
export function normalizeName(name) {
    const plainName = name.trim().toLowerCase().replace(/\.$/, '');

    return domainToASCII(plainName) || plainName;
}

/** Patterns can be written in Punycode or with the real letters. */
export function matchesPattern(name, pattern) {
    const expression = pattern
        .trim()
        .normalize('NFC')
        .replace(/\.$/, '')
        .split(/\*+/)
        .map((part) => part.replace(/[\\^$.+?()[\]{}|/]/g, '\\$&'))
        .join('.*');
    const normalizedName = normalizeName(name);

    return [normalizedName, domainToUnicode(normalizedName)].some((candidate) =>
        new RegExp(`^${expression}$`, 'iu').test(candidate),
    );
}
