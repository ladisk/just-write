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
