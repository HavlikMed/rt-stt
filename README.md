# RT-STT Desktop (Electron)

## Run

```bash
bun install
RT_BACKEND_URL=https://api.todofor.ai RT_BACKEND_TOKEN=TMP_SIXZERO_API_KEY bun run desktop
```

## Backend (server)

```bash
bun install
bun run dev
```

Startup logs show `SET` / `NOT SET` for required env vars.

Client talks only to backend endpoints:

- `POST /token`
- `POST /correct`

CLIProxyAPI model list can be queried from:

- `GET http://127.0.0.1:8317/v1/models`

Both accept optional header `x-rtstt-token` (required if `RT_BACKEND_TOKEN` set on server).

## Quick Ubuntu deploy (systemd)

```bash
sudo mkdir -p /opt/rt-stt && sudo chown $USER:$USER /opt/rt-stt
# copy repo to /opt/rt-stt
cd /opt/rt-stt
bun install --production
```

Create `/etc/systemd/system/rt-stt.service`:

```ini
[Unit]
Description=RT-STT backend
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/rt-stt
Environment=ELEVENLABS_API_KEY=YOUR_ELEVENLABS_API_KEY
Environment=RT_BACKEND_TOKEN=TMP_SIXZERO_API_KEY
ExecStart=/usr/bin/env bun run server.ts
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now rt-stt
sudo systemctl status rt-stt
```

Put Caddy/Nginx in front with HTTPS and reverse proxy to `127.0.0.1:38741`.

## Build installers

```bash
bun run dist
```

## SpeechMike HID

- Uses Electron WebHID (no native `node-hid` build step)
- Click `Connect SpeechMike` once to grant permission
- After first grant, app auto-reconnects on next launches
- Generic mapping: any non-zero report = pressed, zero report = released
- Keyboard fallback toggle: `Ctrl/Cmd+Shift+R`
