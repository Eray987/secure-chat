# Secure Chat

**An end-to-end encrypted web messenger with built-in intrusion detection.**
Messages, photos and even emoji reactions are encrypted in the browser with keys the server never has. The server stores and relays ciphertext, and still catches spammers and password guessing without reading a word.

**Live demo:** https://securechat-awk3.onrender.com
<sub>Free hosting: after a quiet spell the first load can take up to a minute while the server wakes up.</sub>

![Secure Chat: a conversation with a photo, a reply, reactions, an edited and a deleted message](docs/screenshots/chat.png)

## Highlights

- **The server can't read anything.** Text, photos, files, reply quotes and reaction emoji are all encrypted client-side with the Web Crypto API (ECDH P-256, HKDF, AES-256-GCM).
- **The password never leaves the browser.** It is stretched into two keys: one to log in with, one that locks your private key. That is what lets you sign in from any device without the server holding a usable key.
- **Spam detection without reading messages.** Repeats are spotted through HMAC tags only the two participants can compute, so even a one-word "ok" can't be guessed from them.
- **Man-in-the-middle protection.** Safety codes to compare in person, plus a warning if a contact's key ever changes.
- **A real product, not a demo script.** Live deploy, PostgreSQL, 42 backend tests on SQLite and PostgreSQL, CI, Docker, an installable mobile app (PWA) and automatic database migrations.

**Stack:** Python · FastAPI · WebSockets · SQLAlchemy · PostgreSQL (Supabase) · React 19 · TypeScript · Vite · Web Crypto API · Docker · Render · GitHub Actions

## Features

| Messaging | Security |
| --- | --- |
| Real-time one-to-one chat over WebSockets | End-to-end encryption for every message, file and reaction |
| Photos and files up to 8 MB (photos resized, EXIF/GPS stripped) | Safety-code verification and key-change warnings |
| Reply, edit, react with emoji | Intrusion detection: flooding, repeated messages, upload floods, brute force |
| Delete for everyone or just for yourself | Admin security dashboard with live blocks and an event log |
| Read receipts, typing indicator, online status | Change password (other devices signed out) and delete account |
| Installable on phones, light and dark themes | Strict Content Security Policy, row-level security on PostgreSQL |

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser / installed PWA"]
        direction TB
        UI["React + TypeScript UI"]
        WC["Web Crypto API<br/>encrypts and decrypts everything"]
        IDB[("IndexedDB<br/>non-extractable private key")]
        SW["Service worker<br/>app shell cache"]
        UI --> WC --> IDB
    end

    subgraph Render["Render: Docker container, HTTPS"]
        direction TB
        API["FastAPI REST<br/>auth, history, files, admin"]
        WS["WebSocket hub<br/>ciphertext to sender + recipient only"]
        IDS["Intrusion detection<br/>rate limits, HMAC repeat tags, lockouts"]
        API --> IDS
        WS --> IDS
    end

    DB[("Supabase PostgreSQL<br/>ciphertext, locked keys,<br/>Argon2 hashes, security log")]
    GH["GitHub Actions<br/>tests on every push,<br/>keep-alive every 3 days"]

    Browser <-->|"HTTPS + WSS<br/>encrypted data only"| Render
    Render --> DB
    GH -.-> Render
```

What each part can see:

| Component | Sees | Never sees |
| --- | --- | --- |
| Browser | Everything you are allowed to read | Other users' private keys |
| FastAPI + WebSocket hub | Who talks to whom and when, message sizes | Message text, photos, file names, reply quotes, reaction emoji, your password |
| Database | Ciphertext, wrapped private keys, Argon2 hashes of login keys | Anything readable without a key held only by a browser |

## How the encryption works

```mermaid
sequenceDiagram
    participant A as Alice's browser
    participant S as Server
    participant B as Bob's browser
    Note over A: PBKDF2(password) gives a login key and a wrap key
    A->>S: register(login key, public key, private key locked with wrap key)
    Note over S: stores Argon2(login key), public key, locked blob
    A->>S: GET Bob's public key
    Note over A: ECDH(Alice private, Bob public), HKDF gives an AES-GCM key
    A->>S: {iv, ciphertext, repeat tag}
    S->>B: {iv, ciphertext}
    Note over B: ECDH(Bob private, Alice public) gives the same key, decrypt
```

1. **Password into two keys.** PBKDF2-SHA256 (600,000 iterations) turns the password into a *login key*, sent to the server and stored only as an Argon2 hash, and a *wrap key*, which never leaves the browser.
2. **Identity key pair.** At sign-up the browser creates an ECDH P-256 key pair and uploads the private key only after encrypting it with the wrap key. After unlocking it is kept as a non-extractable `CryptoKey`.
3. **Conversation keys.** Both people derive the same secret with ECDH and expand it with HKDF into an AES-256-GCM key for content and an HMAC key for spam tags. The sender→recipient direction is bound in as additional authenticated data.
4. **Files.** Each file gets its own random AES-256-GCM key. Only the encrypted bytes are uploaded; the key, IV, name and type travel inside an encrypted message. The server keeps an opaque blob and serves it only to the two participants.
5. **Replies, edits, reactions.** Reply quotes live inside the ciphertext, edits are re-encrypted and replace the old ciphertext, and reaction emoji are encrypted with the conversation key, bound to the message and the person reacting.
6. **Deleting.** *Delete for everyone* wipes the ciphertext and the file from the database and leaves a marker; *delete for me* hides a message on all of your devices.
7. **Changing the password** re-locks the same private key with the new password, so history stays readable and safety codes don't change. A per-user token version signs out every other device instantly.
8. **Verifying keys.** Each contact's key fingerprint is pinned on first use and a change pauses sending with a warning. Comparing the 30-digit safety code confirms nobody, the server included, swapped a key.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/server-view.png" alt="Server view: the same conversation as stored on the server, as IVs and ciphertext"><br><sub><b>Server view</b> shows exactly what the database holds.</sub></td>
<td width="50%"><img src="docs/screenshots/safety-code.png" alt="Safety code dialog with six groups of five digits"><br><sub><b>Safety code</b> to compare in person or on a call.</sub></td>
</tr>
</table>

## Intrusion detection

| Rule | Default | Response |
| --- | --- | --- |
| Flooding | more than 10 messages, edits or reactions in 5 s | Sending paused |
| Repeated message | the same HMAC tag 5 times in a row | Sending paused |
| Escalation | each new block within 24 h | The pause doubles: 30 s, 60 s, 120 s… up to 15 min |
| Login brute force | 5 failures per username in 15 min, or 30 per IP | Login locked for 5 min |
| Upload flood | more than 30 uploads in 10 min, or 100 MB stored per user | Upload refused |

Rules are keyed by account id, so renaming yourself doesn't reset a block, and every event is written to a `security_events` table. Accounts listed in `ADMIN_USERNAMES` get a **Security dashboard** with live blocks, locked usernames and IPs and a filterable log. It never shows message content because the server doesn't have it.

<table>
<tr>
<td width="62%"><img src="docs/screenshots/security-dashboard.png" alt="Security dashboard with counters, an active spam block and the event log"></td>
<td width="38%"><img src="docs/screenshots/spam-blocked.png" alt="Phone screen showing a spam block banner with a countdown"></td>
</tr>
</table>

## Security model and limits

The server **can't** read messages, files or reactions, learn your password, or use your private key. It **can** see who talks to whom and when, message sizes and usernames; hiding that metadata takes much heavier designs such as sealed sender or mixnets.

Known limits, stated plainly:

- **Web end-to-end encryption trusts the code it is served.** A compromised server could ship malicious JavaScript. Signed native apps reduce this; here a strict Content Security Policy and zero third-party scripts narrow it.
- **No forward secrecy yet.** One long-term key pair per user, so a stolen private key and password would expose past messages. The Double Ratchet from the Signal protocol is the natural next step.
- **A forgotten password means lost messages**, because the password is what unlocks the key.
- **One server process.** Live connections and detector counters are in memory; scaling out would need Redis pub/sub and shared state.

## Screenshots

<table>
<tr>
<td width="62%"><img src="docs/screenshots/settings.png" alt="Settings page with password change and account deletion"><br><sub><b>Settings:</b> change password, delete account.</sub></td>
<td width="38%"><img src="docs/screenshots/mobile-dark.png" alt="The conversation on a phone in dark mode"><br><sub><b>Phone, dark mode.</b></sub></td>
</tr>
</table>

## Install on your phone

- **Android, Chrome, Edge:** open the demo and tap **Install** in the sidebar, or *Install app* in the browser menu.
- **iPhone, iPad:** open the demo in Safari, tap **Share**, then **Add to Home Screen**.

The service worker caches only the app shell and its hashed assets. API calls and the WebSocket are never cached, so messages and keys always come from the server.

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

Open it in two browser profiles (or a normal and a private window), create two accounts and start chatting. SQLite is used by default; API docs are at http://localhost:8000/api/docs.

**With Docker (app + PostgreSQL):** `docker compose up --build`, then open http://localhost:8000.

## Tests

```bash
cd backend && pytest -q
# against PostgreSQL:
TEST_DATABASE_URL=postgresql://user@localhost/securechat_test pytest -q
```

42 tests cover sign-up and login, brute-force lockout, that messages reach only the sender and recipient, spam and upload limits, file access control, replies, edits, reactions, both kinds of deletion, password change and session revocation, account deletion, admin-only endpoints, security headers and migrating an older database. GitHub Actions runs them and builds the frontend on every push.

## Deploy (free)

1. Push this repo to GitHub.
2. Create a free PostgreSQL database, for example on [Supabase](https://supabase.com) or [Neon](https://neon.tech), and copy its connection string.
3. On [Render](https://render.com), choose **New → Blueprint** and pick the repo. [`render.yaml`](render.yaml) creates the web service with a random `SECRET_KEY`; set `DATABASE_URL` to the connection string and optionally `ADMIN_USERNAMES`.
4. Open the `*.onrender.com` URL once the build finishes. HTTPS and WSS are handled by Render.

On startup the app creates missing tables, adds columns introduced by newer versions and, on PostgreSQL, enables row-level security on every table, which closes Supabase's auto-generated REST API to these tables. The [keep-alive workflow](.github/workflows/keep-alive.yml) wakes the app and touches the database every 3 days so the free tiers don't pause it.

## Project structure

```
backend/
  app/
    main.py          app factory, security headers, serves the built frontend
    realtime.py      WebSocket hub: send, edit, react, delete
    ids.py           intrusion detection
    db.py            engine, startup migrations, row-level security
    models.py        users, messages, attachments, reactions, security events
    routers/         auth (incl. password change, account deletion), users,
                     messages, attachments, admin
  tests/             42 pytest tests
frontend/
  src/lib/crypto.ts  all cryptography (Web Crypto API)
  src/lib/content.ts what goes inside an encrypted message (replies, files)
  src/lib/files.ts   file encryption, photo resizing, EXIF stripping
  src/components/    UI
  public/sw.js       service worker
Dockerfile, docker-compose.yml, render.yaml, .github/workflows/
```

## History

Version 1 was a PySide6 desktop client with a raw TCP socket server and Firebase. Version 2 is a rewrite for the web with a redesigned security model: every session is verified by the server, clients hold no database credentials, messages of any length are encrypted (hybrid encryption instead of raw RSA), and spam detection no longer leaks message hashes.
