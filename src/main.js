import { readFile } from 'node:fs/promises';
import { clean } from './clean.js';
import { createClient } from './cloudflare.js';
import { StopError, UsageError } from './errors.js';
import { help, parseOptions } from './options.js';
import { restore } from './restore.js';
import { withoutControlCharacters } from './text.js';

/** Returns the exit code. */
export async function main(args, environment) {
    const token = environment.CLOUDFLARE_API_TOKEN?.trim() ?? '';

    function writer(stream) {
        return (text) => {
            const lines = text.split('\n').map(withoutControlCharacters).join('\n');
            stream.write(`${token === '' ? lines : lines.replaceAll(token, '***')}\n`);
        };
    }

    const print = writer(process.stdout);
    const printError = writer(process.stderr);

    try {
        return await run(parseOptions(args), { token, environment, print, notify: printError });
    } catch (error) {
        if (error instanceof UsageError) {
            printError(`${error.message}\nSee tunnel-dns-gc --help.`);
            return 2;
        }

        printError(error instanceof StopError ? error.message : `Unexpected error: ${error.stack}`);
        return 1;
    }
}

async function run(options, { token, environment, print, notify }) {
    if (options.command === 'help') {
        print(help.trimEnd());
        return 0;
    }

    if (options.command === 'version') {
        print(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version);
        return 0;
    }

    if (!/^[\x21-\x7e]+$/.test(token)) {
        throw new UsageError('Set CLOUDFLARE_API_TOKEN to a Cloudflare API token.');
    }

    const client = createClient({ token, baseUrl: apiUrl(environment), notify });

    return options.command === 'restore' ? restore(client, options, print) : clean(client, options, print);
}

/** The tests can only choose a port on this computer, so the token cannot go to another host. */
function apiUrl({ TUNNEL_DNS_GC_TEST_PORT: port }) {
    if (port === undefined) {
        return 'https://api.cloudflare.com/client/v4';
    }

    if (!/^\d{1,5}$/.test(port)) {
        throw new UsageError('TUNNEL_DNS_GC_TEST_PORT needs a port number.');
    }

    return `http://127.0.0.1:${port}/client/v4`;
}
