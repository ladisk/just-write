# Deploy

The server is one Node process. It serves the built app and the WebSocket on the public port, and
the admin page on a second port that only listens on 127.0.0.1.

1. On the server, as the service user: clone the repo, then
   `npm ci && npm run build`.
2. Install the unit below as `/etc/systemd/system/just-write.service`, then
   `systemctl daemon-reload && systemctl enable --now just-write`.
3. Point the reverse proxy for `https://<host>/write/` at `http://127.0.0.1:8791`
   (with WebSocket upgrade). It may keep or strip the `/write` prefix.
4. Expose the admin page inside the tailnet only (see "Admin page" below), then pair each device.

```ini
[Unit]
Description=just-write notes server
After=network.target

[Service]
User=justwrite
Group=justwrite
WorkingDirectory=/opt/just-write
ExecStart=/usr/bin/node server/main.ts
Environment=PORT=8791
Environment=HOST=127.0.0.1
Environment=DATA_DIR=/var/lib/just-write
Environment=BASE_PATH=/write
Environment=PUBLIC_URL=https://<host>/write/
Environment=ADMIN_PORT=8792
Environment=ADMIN_URL=https://<host>.<tailnet>.ts.net:9443/admin/
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/just-write
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

## Admin page

The admin page lists devices (rename, revoke), users and shares, and makes pairing codes. The server
serves it only on `127.0.0.1:ADMIN_PORT` (default 8792; `ADMIN_PORT=0` turns it off), never on the
public port. `ADMIN_URL` is optional. It is the address of the page inside the tailnet. The owner's devices show it as "Admin page" in Settings. Other users and unpaired requests never get it. Serve it to the tailnet with `tailscale serve`, never with `tailscale funnel`:

```sh
tailscale serve --bg --https=9443 http://127.0.0.1:8792
tailscale serve status        # 9443 must show "tailnet only"
tailscale funnel status       # only /write may be public
```

Then open `https://<host>:9443/admin/` from a device in the tailnet. The page shows the Tailscale
login that `tailscale serve` passes on (not for tagged devices); that is information only, the
separate listener is the guard. `PUBLIC_URL` is the app address in the QR code of a pairing code.

### Maths solver

"Solve maths" uses an OpenAI-compatible service (OpenRouter by default). The service URL (https
only), the models and the reasoning effort are set in the "Maths solver" section of the admin page,
and only there. Each user needs their own API key (OpenRouter: openrouter.ai/keys): a user sets it
in the app under Settings > Maths solver from any of their devices, or the admin page sets or clears
it per user. All of it is kept in `DATA_DIR/math.json` (mode 600); a key is never sent to a device,
and both pages show only its last 4 characters. A `math.json` with one `apiKey` from before becomes
the owner's key.

## Pair a device

1. On the admin page, "New pairing code" (with more than one user, pick the user first). The page
   shows a code such as `TP47-2ECD`, a QR code and a 10-minute countdown. A code works once.
2. On the device, scan the QR code, or open `https://<host>/write/` and type the code. The device
   name is filled in from the browser ("iPad Safari"); change it if you like, then tap Pair.
3. On the iPad, the app on the home screen has its own storage: pair it there too (a second code).

From a shell on the server: `DATA_DIR=/var/lib/just-write PUBLIC_URL=https://<host>/write/ npm run pair -- [user id]`
prints a code and its link. The old setup links still work:
`DATA_DIR=/var/lib/just-write PUBLIC_URL=https://<host>/write npm run key -- ipad` (open the link once on the device).

To lock a device out, "Revoke" on the admin page: its key stops working at once and its open
connection closes.

To update: `git pull && npm ci && npm run build && systemctl restart just-write`. A copy without the git folder sets `APP_COMMIT=<short commit>` for `npm run build`, so the app shows its version.
Devices pick up the new app on their next start (the service worker updates in the background).

Back up `DATA_DIR`: the notes are plain JSON files there. One way:

- On the server, a daily systemd timer runs a script that makes
  `/var/backups/just-write/just-write-<date>.tar.gz` (`tar -C /var/lib -czf ... just-write`)
  and keeps the last 14.
- On another machine, a daily timer copies that folder:
  `rsync -a root@<server>:/var/backups/just-write/ ~/backups/just-write/`.
  It runs when that machine is on (`Persistent=true`), and keeps every archive it got.

To restore: stop the service, unpack an archive into `/var/lib`, then start the service.

## A tablet on Tailscale: reach one port only

The app itself is reached over the public address, so a tablet needs Tailscale only for the admin
page (or for a laptop-only setup). By default every Tailscale device can reach every other one.
To limit a tablet to one port on the server:

1. In the Tailscale admin console, Machines, give the tablet the tag `tag:ipad`
   ("Edit ACL tags..."). A tagged device no longer counts as one of your own devices, so rules
   for your devices do not apply to it.
2. In Access controls, allow your own devices as before and the tablet only the admin port
   (here 9443; use the port the admin page is served on):

```json
{
  "tagOwners": { "tag:ipad": ["autogroup:admin"] },
  "hosts": { "vps": "<server Tailscale IP>" },
  "acls": [
    { "action": "accept", "src": ["autogroup:member"], "dst": ["*:*"] },
    { "action": "accept", "src": ["tag:ipad"], "dst": ["vps:9443"] }
  ],
  "ssh": [
    { "action": "check", "src": ["autogroup:member"], "dst": ["autogroup:self"], "users": ["autogroup:nonroot", "root"] }
  ]
}
```

The policy covers the whole Tailscale network: merge the `tag:ipad` lines into an existing policy
instead of replacing it. The tablet then has no SSH and no other service on the server, and cannot
reach any other device. If it is lost, remove it under Machines.
