# Secure Chat

An end-to-end encrypted web messenger. Messages are encrypted in the browser with keys the server never has, so the server stores and relays only ciphertext. A built-in intrusion detection system pauses spammers and locks out password guessing.

**Live demo:** https://securechat-awk3.onrender.com (free instance: the first load after a while can take ~30 s)

**Stack:** FastAPI · WebSockets · SQLAlchemy (PostgreSQL / SQLite) · React 19 + TypeScript · Web Crypto API · Docker

![Chat](docs/screenshots/02_chat.png)

The **Server view** toggle swaps every message for exactly what the database holds:

![Server view](docs/screenshots/03_server_view.png)

| Safety code verification | Spam protection | Mobile |
| --- | --- | --- |
| ![Safety code](docs/screenshots/04_safety.png) | ![Blocked](docs/screenshots/05_blocked.png) | ![Mobile](docs/screenshots/07_mobile_chat.png) |

## Features

- One-to-one chat in real time over WebSockets, with read receipts, typing and presence
- Reply, edit, react with emoji, delete for everyone or just for yourself (like WhatsApp)
- Encrypted photos and files (up to 8 MB): photos are resized and stripped of EXIF/GPS data in the browser before encryption
- End-to-end encryption: ECDH P-256 key agreement, HKDF, AES-256-GCM
- Passwords never leave the browser; the server only sees a derived authentication key
- Log in from any browser: your private key is stored server-side in a form only your password can unlock
- Settings: change your password (the key is re-locked in the browser, other devices are signed out) or delete your account and all its data
- Safety codes and key pinning to detect a swapped key (man-in-the-middle)
- Intrusion detection: message flooding, repeated-message spam, login brute force, with escalating blocks
- Security dashboard for admins: live blocks, login locks and a filterable event log
- Installable app (PWA): add it to your phone's home screen and it opens full screen like a native app
- Responsive layout, light and dark themes
- Tested backend (pytest), CI on GitHub Actions, one-command deploy to Render

## How the encryption works

```mermaid
sequenceDiagram
    participant A as Alice's browser
    participant S as Server
    participant B as Bob's browser
    Note over A: PBKDF2(password) → auth key + wrap key
    A->>S: register(auth key, public key, private key wrapped with wrap key)
    Note over S: stores Argon2(auth key), public key, wrapped blob
    A->>S: GET Bob's public key
    Note over A: ECDH(Alice priv, Bob pub) → HKDF → AES-GCM key
    A->>S: {iv, ciphertext, repeat tag}
    S->>B: {iv, ciphertext}
    Note over B: ECDH(Bob priv, Alice pub) → same key → decrypt
```

1. **Password → two keys.** The browser runs PBKDF2-SHA256 (600,000 iterations) on the password. Half of the output is an *auth key* sent to the server, which stores it only as an Argon2 hash. The other half is a *wrap key* that never leaves the browser.
2. **Identity key pair.** On sign-up the browser generates an ECDH P-256 key pair. The private key is encrypted with the wrap key (AES-GCM) before upload, so you can sign in from another device, but the server cannot use it. After unlocking, it is kept as a non-extractable `CryptoKey`.
3. **Conversation keys.** Both participants compute the same shared secret with ECDH and derive two keys from it with HKDF: an AES-256-GCM key for messages and an HMAC key for spam detection. The sender→recipient direction is bound as additional authenticated data.
4. **Spam detection without reading messages.** Each message carries an HMAC "repeat tag" of its normalized text. The server can see that the same tag repeats, but without the HMAC key it cannot work out what the message says, not even for short words like "ok".
5. **Files.** Each file gets its own random AES-256-GCM key. The browser uploads only the encrypted bytes; the key, IV, file name and type travel inside an end-to-end encrypted message. The server stores an opaque blob and its size, and serves it only to the sender and the recipient.
6. **Replies and deletion.** Which message you reply to, and the quoted snippet, are inside the encrypted message, so the server can't see who replied to what. *Delete for everyone* wipes the ciphertext (and the file, for a photo) from the database and leaves only a "deleted" marker; *delete for me* hides a message on all of your devices while the other person keeps it.
7. **Edits and reactions.** An edit is re-encrypted in the browser and replaces the old ciphertext. Reactions are encrypted with the conversation key too (bound to the message and the person reacting), so the server knows that someone reacted, but not with which emoji.
8. **Changing the password.** The browser opens the wrapped private key with the old password and locks it again with the new one, so the key pair stays the same: old messages remain readable and contacts' safety codes don't change. Each account has a token version that goes up with every password change, which instantly invalidates sessions on all other devices.
9. **Deleting the account.** After the password is confirmed, the server deletes the user, every message they sent or received, their files, reactions and hidden-message markers, and anonymises their entries in the security log. People they talked to see the conversation disappear.
10. **Verifying keys.** Each contact's key fingerprint is pinned on first use; if it ever changes, the app warns you and pauses sending. Comparing the 30-digit safety code in person confirms that nobody, the server included, has substituted a key.

## Intrusion detection

| Rule | Default | Response |
| --- | --- | --- |
| Flooding | more than 10 messages in 5 s | Sending paused |
| Repeated message | same repeat tag 5 times in a row | Sending paused |
| Escalation | each new block within 24 h | Pause doubles: 30 s, 60 s, 120 s… (max 15 min) |
| Login brute force | 5 failures per username in 15 min, or 30 per IP | Login locked for 5 min |
| Upload flood | more than 30 uploads in 10 min, or 100 MB stored per user | Upload refused |

Rules are keyed by the authenticated user id, so renaming yourself does not reset a block. Every block and every failed login is written to the `security_events` table. Thresholds live in `IDSConfig` in [`backend/app/ids.py`](backend/app/ids.py).

### Security dashboard

![Security dashboard](docs/screenshots/08_security.png)

Accounts listed in `ADMIN_USERNAMES` get a **Security dashboard** entry in the sidebar. It refreshes every 5 seconds and shows who is blocked right now and for how long, locked usernames and IPs, and the event log with filters. It never shows message content, because the server doesn't have it. The API behind it is `GET /api/admin/overview` and `GET /api/admin/events`, and both return 403 for everyone else.

Register the account first and only then add its username to `ADMIN_USERNAMES`; otherwise someone else could register that name.

### Database housekeeping on startup

New tables are created automatically, columns added in later versions are added to existing tables, and on PostgreSQL every table gets row-level security switched on. That last step matters on Supabase, which otherwise exposes tables through its own REST API; the app itself connects as the tables' owner, so RLS doesn't restrict it.

## Security model and limits

What the server **can't** do: read messages, learn your password, or use your private key.

What it **can** see: who talks to whom and when, message sizes, and your username. Hiding that metadata needs much heavier designs (for example sealed sender or mixnets).

Known limits, stated plainly:

- **Web E2E trusts the code it is served.** A compromised server could ship malicious JavaScript. Native apps and signed builds reduce this; this project mitigates it with a strict Content Security Policy and no third-party scripts.
- **No forward secrecy.** One long-term key pair per user. A leaked private key and password would expose past messages. The Signal protocol's Double Ratchet solves this and is the natural next step.
- **Forgotten password = lost messages**, because the password is what unlocks the key.
- **Single server process.** Live connections and intrusion-detection counters are in memory; scaling out would need Redis pub/sub and a shared store.

## Install on your phone

- **Android / Chrome / Edge:** open the demo and tap **Install** in the sidebar (or *Install app* in the browser menu).
- **iPhone / iPad:** open the demo in Safari, tap **Share**, then **Add to Home Screen**.

The service worker ([`frontend/public/sw.js`](frontend/public/sw.js)) caches only the app shell and its hashed assets, so the app opens instantly; API calls and the WebSocket are never cached, so messages and keys always come from the server.

## Run locally

Requirements: Python 3.12+ and Node 20+.

```bash
# backend (terminal 1)
cd backend
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
uvicorn --factory app.main:create_app --reload --port 8000

# frontend (terminal 2)
cd frontend
npm install
npm run dev        # http://localhost:5173, proxies /api and /ws to :8000
```

Open the app in two browser profiles (or a normal and a private window), create two accounts and start chatting. SQLite is used by default; API docs are at http://localhost:8000/api/docs.

**With Docker (app + PostgreSQL):** `docker compose up --build`, then open http://localhost:8000.

## Tests

```bash
cd backend && pytest -q
# against PostgreSQL:
TEST_DATABASE_URL=postgresql://user@localhost/securechat_test pytest -q
```

The suite covers registration and login, brute-force lockout, that messages reach only the sender and recipient, spam blocking, admin-only access to the dashboard API and security headers.

## Deploy to Render (free)

1. Fork or push this repo to GitHub.
2. Create a free PostgreSQL database (for example on [Supabase](https://supabase.com) or [Neon](https://neon.tech)) and copy its connection string.
3. On [Render](https://render.com): **New → Blueprint** and select the repo. [`render.yaml`](render.yaml) creates the web service with a random `SECRET_KEY`; paste the connection string into `DATABASE_URL` when asked.
4. Wait for the build, then open the `*.onrender.com` URL. HTTPS and WSS are handled by Render.

Free Render instances sleep when idle, so the first request can take ~30 s. Render's own free Postgres is deleted after 30 days, which is why the database lives elsewhere. The [keep-alive workflow](.github/workflows/keep-alive.yml) calls `/api/health/db` every 3 days so a free Supabase project is never paused for inactivity; set the repository variable `APP_URL` if your URL differs.

## Project structure

```
backend/
  app/
    main.py         app factory, security headers, serves the built frontend
    realtime.py     WebSocket endpoint and connection manager
    ids.py          intrusion detection
    routers/        auth, users, messages, admin
    models.py       users, messages (ciphertext only), security events
  tests/
frontend/
  src/lib/crypto.ts     all cryptography (Web Crypto API)
  src/lib/realtime.ts   WebSocket client with reconnect
  src/components/       UI
Dockerfile, docker-compose.yml, render.yaml
```

## History

Version 1 was a PySide6 desktop client with a raw TCP socket server and Firebase. Version 2 is a rewrite that moved to the web and redesigned the security model, fixing issues found in review: the server now verifies every session, the client no longer holds database admin credentials, messages of any length are encrypted (hybrid instead of raw RSA), and spam detection no longer leaks message hashes.
