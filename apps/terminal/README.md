# Terminal: BReal Token & Payment UI

> Reference implementation for deploying the BReal SPL token on Solana Devnet (for testing and demonstration purposes) and running a local terminal-style payment UI.

> 📖 **For the system overview, architecture, and how this component fits into the wider stack, see the [root README](../../README.md).** This document covers the Terminal component only: token deployment scripts, demo setup, and on-chain references.

This folder contains two parts:

- **`scripts/`** holds the TypeScript scripts that create the BReal SPL token mint, configure authorities, create the deployer's Associated Token Account (ATA), and mint the initial supply.
- **`app/`** is a browser-based terminal UI (React + Vite) that runs an ATM-style payment flow. The operator picks an asset (BREAL by default, SOL as a demo fallback) and an amount. The app creates a payment in Prospera OS, the user pays from a connected wallet (Phantom or Solflare), and the backend confirms the on-chain transaction before the success screen is shown. Status is driven by polling `GET /payments/:id`, so the backend remains the source of truth.

> BReal issuance is intended to be structured through Hadron by Tether. The on-chain assets and flows below exist on Solana Devnet for testing and demonstration purposes.

---

## Token Configuration

| Field | Value |
|---|---|
| Name | BReal |
| Symbol | BREAL |
| Decimals | 6 |
| Initial Supply | 1,000,000 BREAL |
| Mint Address | `9yC8LkyqpCFtXyBpEGBfrRtYu4nVc4VS3JGQQJmgJXr8` |
| Mint / Freeze Authority | Deployer wallet |
| Network | Solana Devnet |

---

## Prerequisites

| Requirement | Version |
|---|---|
| Node.js | 18+ |
| npm | 9+ |
| Solana CLI | 3.x+ |

**Install the Solana CLI on Windows:**

```powershell
& "$env:USERPROFILE\Downloads\agave-install-init-x86_64-pc-windows-msvc.exe" stable
```

Download the installer from: https://github.com/anza-xyz/agave/releases/latest

**Install the Solana CLI on macOS / Linux:**

```bash
sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
```

---

## Part 1: Token Deployment

### Setup

1. Install dependencies

```bash
npm install
```

2. Create a local wallet

```bash
solana-keygen new --outfile ~/.config/solana/id.json
```

This wallet acts as mint authority, freeze authority, and transaction payer. Store the seed phrase securely.

3. Configure the network

```bash
solana config set --url https://api.devnet.solana.com
```

4. Fund the wallet

```bash
solana airdrop 2
solana balance
```

If the CLI airdrop is rate-limited, use https://faucet.solana.com. A minimum of 0.05 SOL is required for fees.

### Run

Scripts defined in `package.json`:

| Command | Description |
|---|---|
| `npm run create-token` | Deploys the BReal mint and writes `mint-address.json` |
| `npm run mint-token` | Creates the deployer ATA and mints 1,000,000 BREAL |

Run them in order:

```bash
npm run create-token
npm run mint-token
```

A third script, `scripts/fund-test-wallet.ts`, transfers BREAL from the deployer to a payer wallet for testing. It has no npm alias. Run it directly:

```bash
$env:SOLANA_RPC_URL="https://api.devnet.solana.com"   # PowerShell
npx ts-node scripts/fund-test-wallet.ts
```

Edit `RECIPIENT` in the file before running. The recipient also needs a small SOL balance for fees (faucet: https://faucet.solana.com).

### Expected Output

**create-token**

```
Deploying BReal (BREAL) on Solana devnet...

RPC endpoint     : https://api.devnet.solana.com
Deployer wallet  : <WALLET_ADDRESS>
Token mint created.
Mint Address     : <MINT_ADDRESS>
Mint address saved to mint-address.json
```

**mint-token**

```
Minting 1,000,000 BREAL on Solana devnet...

ATA Address      : <ATA_ADDRESS>
Mint Tx          : <TX_SIGNATURE>
Explorer         : https://explorer.solana.com/tx/<TX_SIGNATURE>?cluster=devnet
```

---

## Part 2: Payment Terminal

The deployer wallet acts as the merchant. A separate wallet acts as the payer.

### Run the Terminal

Scripts defined in `app/package.json`:

| Command | Description |
|---|---|
| `npm run dev` | Vite dev server (default: `http://localhost:5173`) |
| `npm run build` | `tsc && vite build` |
| `npm run preview` | Serve the production build |

```bash
cd app
npm install --legacy-peer-deps
npm run dev
```

To access from another device on the same network (e.g. a mobile browser):

```bash
npm run dev -- --host
```

Then open the `Network` URL shown in the terminal output.

The default RPC is `https://api.devnet.solana.com`. Override with `VITE_RPC_URL` in a `.env` file inside `app/`.

### Backend integration env vars

The Terminal creates and tracks every payment through Prospera OS (see `backend/prospera-os/`). Two env vars control this:

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | `http://localhost:3000/api/v1` | Base URL for the Prospera OS REST API. |
| `VITE_MERCHANT_WALLET_ID` | _(unset)_ | UUID v4 of the internal merchant wallet on the backend. Required by `POST /payments/create`. The Terminal raises a clear error at submit time if this is not set. |

Set them in `app/.env` before running `npm run dev`. After the user's wallet broadcasts the payment, the Terminal posts the resulting transaction signature to `POST /payments/:id/confirm-external` so the backend can verify it on-chain and mark the payment `COMPLETED`.

### Recommended Demo Flow

**Prerequisites**

- Prospera OS is running locally (`npm run start:dev` inside `backend/prospera-os/`) and reachable at `VITE_API_BASE_URL`.
- A merchant wallet has been provisioned on the backend (`POST /wallet/create`) and its UUID is set as `VITE_MERCHANT_WALLET_ID` in `app/.env`.
- For BREAL demos, `BREAL_MINT_ADDRESS` is set in the backend `.env`.
- The payer wallet (Phantom / Solflare) holds enough balance for the chosen asset:
  - **BREAL.** The payer needs BREAL tokens (use `scripts/fund-test-wallet.ts`) and a small SOL balance to cover the transaction fee. The first BREAL payment to a given merchant also creates the merchant's Associated Token Account on-chain, which costs around 0.002 SOL of rent that the payer covers. Subsequent payments to the same merchant skip this.
  - **SOL.** The payer needs at least the requested amount plus a small fee buffer.
  - SOL for both cases can be topped up at https://faucet.solana.com.

**Steps**

1. Open the terminal at `http://localhost:5173`.
2. Pick the asset on the idle screen. BREAL is selected by default. SOL is available as a demo mode.
3. Enter the amount and click **Generate Payment Request**. The Terminal calls `POST /payments/create` and switches to the awaiting screen with a Solana Pay QR code.
4. Click **Connect Wallet** and select Phantom or Solflare.
5. Click **Pay** and approve the transaction in the wallet popup.
6. The Terminal forwards the resulting transaction signature to `POST /payments/:id/confirm-external`. The backend fetches the transaction from the Solana RPC, verifies the recipient and the amount, and updates the payment to `COMPLETED`. The Terminal's polling loop picks this up on the next tick and shows the success screen with a **View on Explorer** link.

The Terminal never marks a payment as successful on its own. If the wallet succeeds but the backend rejects confirmation (wrong recipient, wrong amount, wrong mint), the failure surfaces as a clear error and the payment record stays `PENDING` until it expires.

### QVAC signal

The Terminal payment flow is unchanged by the QVAC layer. QVAC is an internal operational signal that Prospera OS attaches to a payment record when the intent is created, and it is surfaced to operators in the dashboard. It is advisory only. The payer never sees the QVAC signal in the Terminal UI, and it never blocks payment creation. See the root README for details.

### QR Code

Each payment request generates a Solana Pay Transfer Request URL via `@solana/pay`:

```
solana:<recipient>?amount=<amount>&spl-token=<mint>&label=BReal%20ATM&message=...
```

For SOL payments the `spl-token` parameter is omitted, so the QR encodes a native SOL transfer. The format is compatible with major Solana wallets on mainnet. On devnet, mobile wallet QR scanners may not fully support SPL token Solana Pay flows, so the browser wallet flow is the recommended path for local devnet testing.

---

## Project Structure

```
apps/terminal/
├── README.md                  ← this file
├── package.json               (scripts: create-token, mint-token)
├── tsconfig.json
├── mint-address.json          auto-generated by create-token.ts
├── scripts/
│   ├── create-token.ts        deploys the BReal token mint
│   ├── mint-token.ts          creates deployer ATA and mints initial supply
│   └── fund-test-wallet.ts    transfers BREAL to a test payer wallet
└── app/                       Terminal UI (React + Vite)
    ├── package.json           (scripts: dev, build, preview)
    ├── index.html
    ├── vite.config.ts
    ├── tsconfig.json
    └── src/
        ├── main.tsx           wallet adapter providers + app root
        ├── App.tsx            payment state machine (idle/awaiting/success/failed)
        ├── config.ts          token, merchant, network constants
        ├── lib/api.ts         REST client for Prospera OS (create / poll / confirm-external)
        ├── env.d.ts           Vite + typed import.meta.env
        ├── terminal.css
        └── hooks/
            └── usePaymentDetection.ts   legacy RPC-polling hook (kept for reference, not used)
```

---

## Deployment Reference

| Field | Value |
|---|---|
| Mint Address | `9yC8LkyqpCFtXyBpEGBfrRtYu4nVc4VS3JGQQJmgJXr8` |
| ATA Address | `3uzKCkxtcTmorMAhzCcoVdLB6fAD3Y7k28cYhr32j9c6` |
| Mint Transaction | `3zpWkF8Z5aXTPQFGxRyn3PoUFoxvnq1zES7Kaa5KCH4YE7L3Rz13PeacxSaYApPQZaZv6YDovSqXoMcgrSxk82c9` |
| Explorer | [View on Solana Explorer](https://explorer.solana.com/tx/3zpWkF8Z5aXTPQFGxRyn3PoUFoxvnq1zES7Kaa5KCH4YE7L3Rz13PeacxSaYApPQZaZv6YDovSqXoMcgrSxk82c9?cluster=devnet) |

Verification URLs:

```
Transaction:   https://explorer.solana.com/tx/<TX_SIGNATURE>?cluster=devnet
Token mint:    https://explorer.solana.com/address/<MINT_ADDRESS>?cluster=devnet
Token account: https://explorer.solana.com/address/<ATA_ADDRESS>?cluster=devnet
```

---

## Dependencies

### Token scripts (`apps/terminal/package.json`)

| Package | Version | Purpose |
|---|---|---|
| `@solana/web3.js` | ^1.98.0 | Solana RPC client and transaction building |
| `@solana/spl-token` | ^0.4.9 | SPL token program instructions |
| `ts-node` | ^10.9.2 | Run TypeScript scripts without a build step |
| `typescript` | ^5.7.0 | TypeScript compiler |

### Payment terminal (`apps/terminal/app/package.json`)

| Package | Version | Purpose |
|---|---|---|
| `@solana/web3.js` | ^1.98.0 | Solana RPC client |
| `@solana/spl-token` | ^0.4.9 | Token transfer instructions |
| `@solana/pay` | ^0.2.5 | Solana Pay URL encoding |
| `@solana/wallet-adapter-react` | ^0.15.35 | Wallet connection hooks |
| `@solana/wallet-adapter-react-ui` | ^0.9.35 | Wallet connect button |
| `@solana/wallet-adapter-phantom` | ^0.9.24 | Phantom wallet adapter |
| `@solana/wallet-adapter-solflare` | ^0.6.28 | Solflare wallet adapter |
| `qrcode.react` | ^4.1.0 | QR code rendering |
| `bignumber.js` | ^9.1.2 | Precise decimal amounts for Solana Pay |
| `react` / `react-dom` | ^18.3.1 | UI framework |
| `vite` | ^5.4.0 | Development server and build tool |
