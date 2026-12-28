# tunnel-dns-gc

Find the DNS records that point to deleted Cloudflare Tunnels, and delete them.

When you delete a tunnel, its DNS records stay ([cloudflared#354](https://github.com/cloudflare/cloudflared/issues/354)), and `cloudflared` has no command to remove them ([cloudflared#781](https://github.com/cloudflare/cloudflared/issues/781)). If your CI or Terraform creates tunnels, old records pile up. This command looks through all zones that your API token can read:

```
$ npx github:bydarkpixel/tunnel-dns-gc#v0.1.1
Checked 1 zone and 1 account.

ZONE         RECORD              TUNNEL                                DECISION  REASON
example.com  app.example.com     2f089a1b-9f0e-4b52-8c1d-5a7e3b2c9d10  keep      tunnel "production" exists
example.com  pr-128.example.com  b41c7d3e-9f0e-4b52-8c1d-5a7e3b2c9d10  delete    tunnel "pr-128" was deleted on 2026-11-03
example.com  old.example.com     77e0c5aa-9f0e-4b52-8c1d-5a7e3b2c9d10  keep      unknown tunnel, no readable account has it

1 stale record, 2 kept.
Dry run: nothing was changed. Use --delete to delete the stale records.
First check that no Worker route or redirect rule still uses these names.
```

Without `--delete` it only shows the list.

## Set up

You need Node.js 22 or newer and a Cloudflare [API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) with these permissions:

| Permission | Why |
| --- | --- |
| Zone > Zone > Read | to list the zones |
| Zone > DNS > Edit | to read and delete records; Read is enough without `--delete` |
| Account > Cloudflare Tunnel > Read | to see which tunnels exist and which were deleted |

If the command says that it cannot read the accounts, also add Account > Account Settings > Read.

```sh
export CLOUDFLARE_API_TOKEN=...
```

## Use

```sh
npx github:bydarkpixel/tunnel-dns-gc#v0.1.1            # show the list
npx github:bydarkpixel/tunnel-dns-gc#v0.1.1 --delete   # delete the stale records
```

| Option | What it does |
| --- | --- |
| `--delete` | Deletes the stale records. There is no question, so look at the list first. |
| `--check` | Gives exit code 3 if there are stale records. For CI. |
| `--zone <name>` | Looks only at this zone. You can repeat it. |
| `--keep <pattern>` | Never deletes records with this name. `*` stands for any text: `--keep 'static*'`. You can repeat it. |
| `--max <number>` | Deletes nothing if there are more stale records than this. |

| Exit code | Meaning |
| --- | --- |
| 0 | done |
| 1 | stopped because of an error |
| 2 | wrong usage |
| 3 | stale records found, only with `--check` |

## What it deletes

A record is deleted only if all of this is true:

- It is a `CNAME` to `<tunnel ID>.cfargotunnel.com`.
- Cloudflare lists this tunnel as deleted, with a date.
- The tunnel does not exist in any account that the token can read.
- The record is still the same directly before the deletion.

A tunnel that exists but is not connected counts as alive. If one zone, account or page cannot be read, nothing is deleted, and the message says which permission is missing.

## Undo

Before the first deletion, the command saves the records in `tunnel-dns-gc-backup-<time>.json` in the current directory. If that fails, nothing is deleted. To create the records again:

```sh
npx github:bydarkpixel/tunnel-dns-gc#v0.1.1 restore tunnel-dns-gc-backup-20261228T101500000Z.json
```

It skips names that have an A, AAAA, CNAME or NS record again. To restore only some records, remove the others from the file. In CI, keep the file as an artifact.

## Good to know

- **A name can work without its tunnel.** A Worker route or a redirect rule can answer on a proxied name even if the tunnel is gone, but it needs the DNS record. The command does not check this. Protect such names with `--keep`.
- If you have a wildcard record like `*.example.com`, it answers for a name after its own record is deleted.
- An unknown tunnel belongs to an account that the token cannot read, or Cloudflare does not list it any more. Cloudflare does not document how long it lists deleted tunnels. Look for the tunnel ID in your other accounts. If it is not there, delete the record in the dashboard.
- Load balancers can also use a tunnel as an endpoint. They are not checked or changed.
- Do not run it during `terraform apply`. If Terraform manages a record, remove it there, or Terraform creates it again.
- If a deletion fails, the command stops. You can run it again.
- When Cloudflare limits the requests, the command waits up to five and a half minutes, at most three times for one request.
- `<tunnel ID>.fed-cfargotunnel.com` (FedRAMP High) is not supported.

## Help

Questions and bugs: [open an issue](https://github.com/bydarkpixel/tunnel-dns-gc/issues). If you want somebody to set this up for you, write to [DarkPixel](https://dark-pixel.com).

## License

MIT. This is an independent tool, not made by Cloudflare.
