# Public HTTPS for the local backend (Cloudflare Tunnel)

The Expo app bakes its API URL into the JS bundle at build time. A LAN IP only
works on this Wi-Fi and `localhost` only works in an emulator, so any APK handed
to another person needs a **public HTTPS hostname**. This is that hostname.

**Canonical host: `https://api-staxis.zionstand.com`** — referenced by
`app/eas.json` (preview + production), `app/.env`, and
`backend/.env.production`. Change it in all three or none.

A tunnel forwards that public hostname to `localhost:8000` on this machine, so
the app talks to your *local* backend from anywhere — including mobile data and
someone else's phone. Nothing is exposed except the one port you name, and no
inbound firewall rule is needed (the connection is outbound).

## One-time setup

Requires `zionstand.com` to be on Cloudflare (the nameservers must point there —
that's what `route dns` writes into). Named tunnels cannot use
`trycloudflare.com`; those hostnames are random and only come from quick tunnels.

```powershell
winget install --id Cloudflare.cloudflared

cloudflared tunnel login                 # opens a browser, pick the zionstand.com zone
cloudflared tunnel create staxis-api     # writes credentials to ~/.cloudflared/<UUID>.json
cloudflared tunnel route dns staxis-api api-staxis.zionstand.com
```

## Running it

Two terminals — the backend, and the tunnel in front of it:

```powershell
# terminal 1
cd backend; pnpm run start:dev          # binds 0.0.0.0:8000 (PORT in backend/.env)

# terminal 2
cloudflared tunnel run --url http://localhost:8000 staxis-api
```

Verify from the phone's browser: `https://api-staxis.zionstand.com` should
answer exactly like `http://localhost:8000` does. If it 502s, the backend isn't
up on 8000 — the tunnel is fine, the origin isn't.

The hostname is stable across restarts, so an APK built against it keeps working
without a rebuild. Requests fail only while the tunnel isn't running.

## Gotchas

- **`NODE_ENV=development` in `backend/.env` is what allows LAN origins** in the
  CORS check (`main.ts:38`). The native app sends no `Origin` header at all so
  CORS never applies to it, but if you also serve the **web** frontend through a
  tunnel, add that origin to the comma-separated `FRONTEND_URL`.
- **Don't tunnel with `NODE_ENV=production` and a placeholder `COOKIE_DOMAIN`.**
  Cookie scope must match the frontend's — see the Auth section of
  `backend/CLAUDE.md`; a mismatch causes an unrecoverable web login loop. The
  mobile app uses Bearer tokens and is unaffected.
- `nginx/nginx.conf` is for a future VPS deploy. With a tunnel, cloudflared
  talks to Node directly and nginx is not in the path.

## Replacing this with real hosting

When the backend gets deployed properly (Render/Railway/VPS), point
`api-staxis.zionstand.com` at that instead and delete the tunnel. The app needs
no rebuild as long as the hostname and HTTPS stay the same — that's the whole
reason the URL is a stable public name rather than an IP.
