# 💊 PumpLiveTracker - 24/7 Real-Time Streams & Token Tracker

A lightweight, zero-dependency 24/7 tool to track Pump.fun livestreaming coins, their viewers, duration, market cap, and volume — **including coins whose livestreams have ended**.

## Features
- **🔴 24/7 Live Stream Monitoring**: Continuous background tracking of active pump.fun livestreams, stream titles, thumbnails, and viewer counts.
- **⏹️ Ended Streams History**: Preserves coins even after their stream ends, logging total stream duration, starting market cap, ending market cap, and gain/loss.
- **📈 DexScreener Integration**: Background synchronization with DexScreener to update market cap, 24h volume, 1h volume, and price for both active and ended coins.
- **⚡ Zero External Dependencies**: Powered by native Node 22 (`node:sqlite` + `node:http` + native `fetch`).
- **🖥️ Responsive Crypto Terminal UI**:
  - Filter by "Live Now", "Ended Streams", and "All Tracked".
  - Search by ticker symbol, name, or mint address.
  - Sort by Market Cap, 24h Volume, Viewers, Duration, or Gain %.
  - 1-click mint copy button, direct pump.fun and DexScreener links, and stream video player preview.
  - Auto-refresh toggle.

---

## 🚀 Quick Start (Local)

Requires Node.js 22+.

```bash
# Run self-check tests
npm test

# Start the server
npm start
```

Open your browser to: **`http://localhost:3000`**

---

## 🌐 24/7 Online Hosting Guide

### Option 1: Docker / Docker Compose (Recommended for VPS / Hetzner / DigitalOcean)

Run with persistent volume storage for the database:

```bash
docker compose up -d
```

View logs:
```bash
docker compose logs -f
```

### Option 2: Fly.io (Zero-Config with Persistent Volume)

1. Install Fly CLI & login:
   ```bash
   curl -L https://fly.io/install.sh | sh
   fly auth login
   ```
2. Create persistent volume for SQLite (1 GB is plenty and free):
   ```bash
   fly volumes create tracker_data --size 1
   ```
3. Deploy:
   ```bash
   fly deploy
   ```
4. Open the live dashboard:
   ```bash
   fly open
   ```

### Option 3: Railway / Render (GitHub Deploy)
   ```
5. Port defaults to `3000` (or uses `$PORT` automatically provided by cloud platforms).

### Option 3: Standard Linux VPS with PM2

```bash
npm install -g pm2
pm2 start server.js --name pump-tracker
pm2 save
pm2 startup
```

---

## 🔌 API Reference

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Healthcheck and tracker status |
| `/api/stats` | GET | Summary metrics (live count, ended count, total vol) |
| `/api/coins` | GET | Query coins with `status` (`live` / `ended` / `all`), `sort`, `search`, `limit`, `offset` |
| `/api/coins/:mint` | GET | Lookup token details by Solana mint address |
