# All My Money

A Windows desktop app that shows every account in one place: Schwab brokerage, bank and card accounts
(through Plaid), and crypto wallets on Hyperliquid, Ethereum and its layer-2 networks, Solana, Bitcoin and Zcash.
It keeps a daily history and charts net worth over time. Everything stays on your own PC.

## Install

Download `All-My-Money-Setup-<version>.exe` from the latest release and run it. The installed app then keeps
itself up to date from this repository's releases.

## Develop

```
npm ci
npm test          # unit tests, no network
npm run demo      # run from source with made-up demo data
npm run dist      # build the Windows installer into dist/
```

Releases are made by pushing a version tag (`vX.Y.Z`) that matches `package.json` on `main`;
the Release workflow builds, checks and publishes the installer. See SECURITY.md.
