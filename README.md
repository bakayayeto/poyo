# poyo

Minimalist WebRTC peer-to-peer file beam & synced notes — built with a strict Swiss Specimen Sheet interface.

- **Direct P2P:** Files stream directly between peers in 64 KB chunks with `RTCDataChannel` backpressure (`bufferedAmountLowThreshold = 256 KB`) so multi-GB transfers do not spike RAM.
- **Synced Notes:** Instant notes and clipboard snippets over a dedicated `notes` DataChannel with per-room `localStorage` caching.
- **Encryption:** WebRTC DTLS transport plus ephemeral Web Crypto **AES-GCM 256-bit** end-to-end encryption when both peers run in a secure context (`https://` or `localhost`).
- **Zero-Server Fallback:** Falls back automatically to `BroadcastChannel` for instant two-tab local testing if the signaling server is offline.

---

## Structure

- `apps/web` — Vite + React + TypeScript + Tailwind CSS + `qrcode.react`
- `apps/signaling` — Minimal Node.js + `ws` WebSocket signaling server (`GET /health` → `200 ok`)

---

## Local & Same-Wi-Fi Testing

Install dependencies once from the repository root:

```bash
npm install
```

### 1. Start the signaling server

```bash
npm run dev:signaling
```

Runs on `ws://localhost:8080` (`http://localhost:8080/health` returns `ok`).

### 2. Start the web app (exposed to LAN for phone testing)

```bash
npm --workspace=apps/web run dev -- --host
```

- **Same browser (two tabs):** Open `http://localhost:5173` in two tabs with the same room code (works even without the signaling server via `BroadcastChannel`).
- **Phone + laptop on the same Wi-Fi:** Set `VITE_SIGNALING_URL=ws://<your-lan-ip>:8080` in `apps/web/.env`, start Vite with `--host`, open `http://<your-lan-ip>:5173` on your laptop, toggle **show qr**, and scan with your phone to pair in one tap.

---

## Cross-Internet Deployment

### 1. Deploy `apps/signaling` (Render, Railway, or Fly.io)

- **Root Directory:** `apps/signaling`
- **Build Command:** `npm install`
- **Start Command:** `npm start`
- **Health Check Path:** `/health`

Copy the deployed `wss://` URL (e.g. `wss://poyo-signaling.onrender.com`).

### 2. Deploy `apps/web` (Vercel)

- **Root Directory:** `apps/web`
- **Framework Preset:** Vite
- **Environment Variables:**
  - `VITE_SIGNALING_URL` = `wss://<your-signaling-host>`
  - *(Optional, for strict corporate/cellular NATs)*:
    - `VITE_TURN_URL` = `turn:your-turn-host:3478`
    - `VITE_TURN_USERNAME` = `<username>`
    - `VITE_TURN_CREDENTIAL` = `<credential>`

---

## Install as a Mobile / Desktop PWA

- **iOS (Safari):** Open your deployed HTTPS URL → tap **Share** → **Add to Home Screen**.
- **Android (Chrome):** Open your deployed HTTPS URL → tap the **⋮** menu → **Install app** (or **Add to Home screen**).
- **Desktop (Chrome / Edge):** Click the install icon in the address bar.
