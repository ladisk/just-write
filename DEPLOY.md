# Deploy

The server is one Node process. It serves the built app and the WebSocket.

1. On the server, as the service user: clone the repo, then
   `npm ci && npm run build`.
2. Make a key per device: `DATA_DIR=/var/lib/just-write PUBLIC_URL=https://<host>/write npm run key -- ipad`.
   Open the printed link once on that device.
3. Install the unit below as `/etc/systemd/system/just-write.service`, then
   `systemctl daemon-reload && systemctl enable --now just-write`.
4. Point the reverse proxy for `https://<host>/write/` at `http://127.0.0.1:8791`
   (with WebSocket upgrade). It may keep or strip the `/write` prefix.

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
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/just-write
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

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
