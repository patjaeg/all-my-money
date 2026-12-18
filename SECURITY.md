# Security

All My Money is a personal Windows app. It reads balances; it never moves money or trades.

## What never goes in this repository

- Keys, secrets, tokens or passwords of any kind (Schwab, Plaid, Alchemy, CoinGecko, GitHub).
- Wallet addresses, account numbers, balances or any data from a real account.
- The app's local files (`data.json`, `secrets.json`).

Every push is scanned with gitleaks, and GitHub secret scanning with push protection is on.

## How the app keeps credentials

- Keys and sign-in tokens are typed into the app by its owner and saved only on that PC, in
  `%APPDATA%\All My Money\secrets.json`, each value encrypted with Windows DPAPI through Electron's
  `safeStorage`. If Windows secure storage isn't available, the app refuses to save the key.
- Nothing is sent anywhere except the provider each key belongs to (Schwab, Plaid, Alchemy, CoinGecko).
- Error messages shown in the app carry the provider's message, never the request or its key.

## Read-only access

- Schwab: the app calls only `GET /trader/v1/accounts` and `GET /trader/v1/userPreference`. It has no code
  that places, changes or cancels orders. (Schwab's developer program has no read-only scope, so this
  is enforced by the code, not by Schwab.)
- Plaid: only the `transactions` and `investments` products, both read-only. No transfer or payment products.
- Crypto: public addresses only, read from public APIs. The app never asks for a seed phrase or private key.

## The app itself

- Electron windows run with `contextIsolation`, `sandbox` and no `nodeIntegration`; the page talks to the
  app only through a small fixed list of calls, each checked to come from the app's own window.
- A strict Content Security Policy: the page loads only its own files and makes no network requests.
- No remote code is ever loaded. Sign-in pages open in separate sandboxed windows with no access to the app.
- Camera, microphone, location and every other device permission are refused.
- Electron fuses: running as plain Node, `NODE_OPTIONS` and inspector flags are off; the app loads only from
  its own archive, whose integrity is checked at start.
- Demo and screenshot modes exist only when running from source, never in the installed app.

## Updates

- The installed app updates itself only from this repository's GitHub Releases, over HTTPS. Each download is
  checked against the SHA-512 in the release's `latest.yml` before it installs. Downgrades are refused.
- Releases are built and published only by the `Release` workflow on GitHub's own Windows machines, from a
  version tag on `main`, after the secret scan, tests and audit pass.
- The installer is not code-signed. That means the update channel is exactly as safe as the GitHub account
  that owns this repository: anyone who could take over that account could publish an update. Keep two-factor
  sign-in on that account.

## Reporting a problem

Open a private security advisory on this repository (Security → Report a vulnerability).
