import { parseArgs } from 'node:util';
import { UsageError } from './errors.js';

export const help = `Usage:
  tunnel-dns-gc [options]        list DNS records that point to deleted Cloudflare Tunnels
  tunnel-dns-gc restore <file>   create the records of a backup file again

Options:
  --delete          delete the stale records (default: only show them)
  --check           exit with code 3 if there are stale records
  --zone <name>     look only at this zone (repeatable)
  --keep <pattern>  never delete records with this name, * is a wildcard (repeatable)
  --max <number>    delete nothing if there are more stale records than this
  --help            show this text
  --version         show the version

Environment:
  CLOUDFLARE_API_TOKEN   API token with Zone: Read, DNS: Edit and Cloudflare Tunnel: Read

Exit codes:
  0  done
  1  stopped because of an error
  2  wrong usage
  3  stale records found (only with --check)
`;

const definitions = {
    delete: { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    zone: { type: 'string', multiple: true, default: [] },
    keep: { type: 'string', multiple: true, default: [] },
    max: { type: 'string' },
    help: { type: 'boolean', default: false },
    version: { type: 'boolean', default: false },
};

export function parseOptions(args) {
    const { values, positionals } = parse(args);

    if (values.help || values.version) {
        return { command: values.help ? 'help' : 'version' };
    }

    if (positionals[0] === 'restore') {
        return restoreOptions(args, positionals);
    }

    if (positionals.length > 0) {
        throw new UsageError(`Unknown command "${positionals[0]}".`);
    }

    if (values.delete && values.check) {
        throw new UsageError('Use --check or --delete, not both.');
    }

    // An unset CI variable must not turn "--zone $ZONE" into a run over everything.
    if ([...values.zone, ...values.keep].some((value) => value.trim() === '')) {
        throw new UsageError('--zone and --keep need a value.');
    }

    return { command: 'clean', ...values, max: parseMax(values.max) };
}

function parse(args) {
    try {
        return parseArgs({ args, options: definitions, allowPositionals: true });
    } catch (error) {
        throw new UsageError(error.message);
    }
}

function restoreOptions(args, positionals) {
    if (positionals.length !== 2 || args.length !== 2) {
        throw new UsageError('Use "restore" with one backup file and no options.');
    }

    return { command: 'restore', file: positionals[1] };
}

function parseMax(value) {
    if (value === undefined) {
        return Infinity;
    }

    if (!/^\d{1,9}$/.test(value)) {
        throw new UsageError('--max needs a whole number.');
    }

    return Number(value);
}
