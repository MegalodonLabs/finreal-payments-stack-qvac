# Prospera OS Backend

> Backend payments engine for Solana. Wallet provisioning, on-chain settlement, and payment lifecycle management. Wallet infrastructure and transaction signing via Tether WDK.

> 📖 **For the system overview, architecture, and how this component fits into the wider stack, see the [root README](../../README.md).** This document covers Prospera OS only: its API, scripts, configuration, and security notes.

---

## Table of Contents

- [Tech Stack](#tech-stack)
- [Module Layout](#module-layout)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [API Reference](#api-reference)
- [External Wallet Payment Confirmation](#external-wallet-payment-confirmation)
- [QVAC Context Layer](#qvac-context-layer)
- [Example Flows](#example-flows)
- [Security Notes](#security-notes)
- [Scripts](#scripts)

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | NestJS 10 + TypeScript 5 |
| Database | PostgreSQL 14+ |
| ORM | Prisma 5 |
| Blockchain | Solana |
| Wallet SDK | `@tetherto/wdk-wallet-solana` ^1.0.0-beta.5 |
| RPC client | `@solana/web3.js` ^1.98.4 |
| Mnemonic gen | `bip39` ^3.1.0 |
| Encryption | Node.js `crypto` (AES-256-GCM + scrypt KDF) |
| Validation | `class-validator` + `class-transformer` |
| Password hash | `bcryptjs` |

---

## Module Layout

```
src/
├── main.ts                Nest bootstrap, /api/v1 prefix, CORS, global pipes/filters
├── app.module.ts          composes the modules below
├── health/                GET /health
├── auth/                  POST /auth/register
├── wallet/                wallet provisioning, on-chain transfers
│   └── wdk/               IWdkProvider abstraction + StubWdkProvider + SolanaWdkProvider
├── payments/              payment charge create / pay / fetch / confirm-external
├── prisma/                PrismaService module
└── common/filters/        global HTTP exception filter
```

The `IWdkProvider` interface decouples the wallet logic from any specific SDK. `WDK_PROVIDER=stub` runs the full stack without blockchain credentials; `WDK_PROVIDER=solana` activates the real Tether WDK integration. Adding a new chain requires only a new provider class.

Prisma models: `User`, `Wallet`, `Transaction`, `Payment` (see `prisma/schema.prisma`).

---

## Getting Started

### Prerequisites

- Node.js >= 18
- npm >= 9
- PostgreSQL 14+
- (Optional) Solana CLI for devnet airdrops

### Installation

```bash
cd backend/prospera-os
npm install
```

### Configure environment

```bash
cp .env.example .env
```

Edit `.env`. See [Environment Variables](#environment-variables).

### Run migrations

```bash
# First time: push schema and generate client
npx prisma db push
npm run prisma:generate

# Subsequent changes: create and apply a named migration
npm run prisma:migrate
```

### Start the server

```bash
# Development (hot reload)
npm run start:dev

# Production
npm run build && npm run start:prod
```

The API is available at `http://localhost:3000/api/v1`.

### Browse the database (optional)

```bash
npm run prisma:studio
```

---

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `DATABASE_URL` | yes | none | PostgreSQL connection string |
| `PORT` | no | `3000` | HTTP server port |
| `NODE_ENV` | no | `development` | `development` or `production` |
| `BCRYPT_SALT_ROUNDS` | no | `10` | bcrypt cost factor for password hashing |
| `JWT_SECRET` | no | none | Reserved. JWT auth not yet implemented. |
| `WDK_PROVIDER` | no | `stub` | `stub` (no credentials) or `solana` (real) |
| `SOLANA_RPC_URL` | yes if solana | devnet URL | Solana JSON-RPC endpoint |
| `WALLET_ENCRYPTION_KEY` | yes if solana | none | Secret for AES-256-GCM key derivation (min 16 chars) |
| `BREAL_MINT_ADDRESS` | yes if BREAL | none | Base58 mint of the BReal SPL token. Required only when a payment or transfer uses `currency=BREAL`. |
| `BREAL_DECIMALS` | no | `6` | Decimals of the BReal SPL token. |

**Generate a strong encryption key:**
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**RPC endpoint options:**
```
Devnet  (free, for development): https://api.devnet.solana.com
Mainnet (production):            https://api.mainnet-beta.solana.com
Dedicated node (recommended):    https://your-node.quiknode.pro/...
```

---

## API Reference

All endpoints are prefixed with `/api/v1`.

### Health

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Returns API status and database connectivity |

**Response:**
```json
{
  "status": "ok",
  "version": "0.1.0",
  "timestamp": "2026-04-16T12:00:00.000Z",
  "uptime": 120,
  "services": { "database": "up" }
}
```

---

### Auth

| Method | Path | Description |
|---|---|---|
| `POST` | `/auth/register` | Creates a new user account |

**Body:**
```json
{
  "email": "don@finreal.com.br",
  "password": "Secure123",
  "name": "Don"
}
```

**Password rules:** minimum 8 characters, at least one uppercase letter, one lowercase letter, and one digit.

**Response `201`:**
```json
{
  "id": "uuid",
  "email": "don@finreal.com.br",
  "name": "Don",
  "createdAt": "2026-04-16T12:00:00.000Z"
}
```

---

### Wallet

| Method | Path | Description |
|---|---|---|
| `POST` | `/wallet/create` | Provisions a new Solana wallet for a user |
| `GET` | `/wallet/:userId` | Returns all wallets with live on-chain balance |
| `POST` | `/wallet/transfer` | Transfers SOL or an SPL token (e.g. BREAL) to any Solana address |

#### POST /wallet/create

```json
{
  "userId": "uuid",
  "currency": "BRL"
}
```

**Response `201`:** Wallet object with real `address` (base58 public key). `encryptedSeed` is never returned.

#### POST /wallet/transfer

```json
{
  "fromWalletId": "uuid",
  "toAddress": "SolanaBase58Address...",
  "amount": "0.01",
  "currency": "SOL",
  "description": "Optional note"
}
```

`amount` is the human-readable value, up to 9 decimal places. For SPL transfers it is converted to base units using the token's decimals (BREAL = 6). `currency` is optional and defaults to `SOL` for backward compatibility. Phase 2 also accepts `BREAL`. When set to `BREAL`, the backend transfers the SPL token at `BREAL_MINT_ADDRESS` and auto-creates the recipient's Associated Token Account on-chain when needed.

**Response `201`:** Transaction object `{ id, status, txHash, amount, currency, ... }`.

---

### Payments

| Method | Path | Description |
|---|---|---|
| `POST` | `/payments/create` | Creates a payment charge |
| `POST` | `/payments/pay` | Settles a pending payment with an INTERNAL wallet (server-signed) |
| `POST` | `/payments/:id/confirm-external` | Confirms a payment settled by an EXTERNAL wallet (Phantom/Solflare); backend verifies the tx on-chain |
| `GET` | `/payments/:id` | Returns payment status and details |

#### POST /payments/create

```json
{
  "merchantWalletId": "uuid",
  "amount": "0.005",
  "currency": "SOL",
  "description": "Invoice #001",
  "reference": "order-42"
}
```

`currency` is optional and defaults to `SOL`. Supported values are `SOL` (native) and `BREAL` (SPL token). Anything else returns `400`. For `currency=BREAL`, the backend validates `BREAL_MINT_ADDRESS` at create-time and rejects the request with a clear error if it is missing, so no `PENDING` payment is persisted in that case. `reference` is optional but must be unique if provided. Use it as an idempotency key.

**Response `201`:**
```json
{
  "id": "uuid",
  "status": "PENDING",
  "amount": "0.005",
  "currency": "SOL",
  "expiresAt": "2026-04-16T13:00:00.000Z",
  "merchantAddress": "SolanaBase58Address..."
}
```

#### POST /payments/pay

```json
{
  "paymentId": "uuid",
  "fromWalletId": "uuid"
}
```

Settles a payment using an **internal** wallet (one created via `/wallet/create`). The backend signs and broadcasts the transaction itself.

**Response `200`:**
```json
{
  "id": "uuid",
  "status": "COMPLETED",
  "txHash": "5Ky...",
  "transactionId": "uuid",
  "paidAt": "2026-04-16T12:05:00.000Z"
}
```

#### POST /payments/:id/confirm-external

```json
{
  "txHash": "5KyAbcXyZ...solanaSignature"
}
```

Confirms a payment that was settled by an **external** wallet (Phantom, Solflare, any Solana Pay scanner). The Terminal forwards the signature returned by the user's wallet. The backend independently fetches the transaction from `SOLANA_RPC_URL` and verifies, on-chain, that the transaction succeeded (`meta.err === null`) and that the merchant address received funds:

- **SOL.** `postBalance - preBalance` on the merchant account index is at least `payment.amount * 1e9` lamports.
- **BREAL.** An entry exists in `postTokenBalances` with `owner = merchantAddress` and `mint = BREAL_MINT_ADDRESS`, and `postAmount - preAmount` is at least `payment.amount * 10**BREAL_DECIMALS` base units.

Trust model: only `txHash` is trusted from the client. Recipient, amount and asset are re-derived from the stored `Payment` record. The backend retries `getTransaction` up to three times with one-second spacing to absorb RPC propagation lag.

Idempotent: re-submitting the same `txHash` for an already `COMPLETED` payment returns the existing record (no duplicate write). Submitting a different `txHash` for a completed payment returns `400`.

**Response `200`:** Updated `Payment` record (same shape as `GET /payments/:id`) with `status: "COMPLETED"`, `txHash`, `transactionId`, `paidAt`.

**Common 400 reasons:**

- `Transaction not yet visible on-chain. Try again in a moment.` Caused by RPC propagation. Retry the call.
- `Merchant address is not present in this transaction.` The `txHash` points at an unrelated transaction.
- `Insufficient amount transferred.` On-chain delta is below `payment.amount`.
- `No BREAL token transfer to merchant address found in this transaction.` The SPL transfer did not credit the merchant for the expected mint.
- `Payment is already COMPLETED with a different transaction.`
- `Payment has expired.`

---

### Error Envelope

All errors follow a consistent shape:

```json
{
  "statusCode": 404,
  "message": "Payment \"uuid\" not found.",
  "error": "Not Found",
  "path": "/api/v1/payments/uuid",
  "timestamp": "2026-04-16T12:00:00.000Z"
}
```

---

## External Wallet Payment Confirmation

There are two ways to settle a payment in Prospera OS. `POST /payments/pay` is used when the payer holds a wallet that lives inside Prospera (created via `/wallet/create`), in which case the backend signs and broadcasts the transaction itself. `POST /payments/:id/confirm-external` is used when the payer settles from an outside wallet such as Phantom or Solflare. The Terminal uses this second path.

The backend never trusts the frontend's word that a payment succeeded. The Terminal forwards only the on-chain signature returned by the user's wallet, and the backend independently fetches the transaction from `SOLANA_RPC_URL` and verifies it before changing any state.

### How verification works

When `POST /payments/:id/confirm-external` is called, the backend:

1. Loads the payment record, refuses anything that is not `PENDING`, and lazily marks the payment `EXPIRED` if its `expiresAt` has passed.
2. Resolves the asset from `payment.currency` (`SOL` or `BREAL`). For `BREAL` it also resolves `BREAL_MINT_ADDRESS` and `BREAL_DECIMALS` from the environment, returning a clear `400` if the operator forgot to configure them.
3. Calls `connection.getTransaction(txHash, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 })`. RPCs can lag a beat behind the wallet's confirmation callback, so the call is retried up to three times with one-second spacing before giving up.
4. Confirms `meta.err === null` (the transaction did not fail on-chain).
5. For SOL, looks up the merchant's account index in the transaction and checks that `postBalances[i] - preBalances[i] >= payment.amount * 1e9` lamports.
6. For BREAL, scans `postTokenBalances` for an entry where `owner === payment.merchantAddress` and `mint === BREAL_MINT_ADDRESS`, then checks that `postAmount - preAmount >= payment.amount * 10**BREAL_DECIMALS` base units.
7. If everything checks out, persists a `Transaction` row, links it to the payment, and updates the payment to `COMPLETED` with `txHash` and `paidAt`.

### Trust model

The only thing accepted from the client is `txHash`. Recipient, amount, and asset are read from the stored `Payment` and re-derived from the on-chain transaction. A request that submits a real signature for a transaction that does not credit the merchant, or that credits the wrong amount, or that uses the wrong mint, is rejected with a clear `400`. The payment stays `PENDING` and a different `txHash` can still be submitted later.

### Idempotency

Submitting the same `txHash` for a payment that is already `COMPLETED` returns the existing record without writing anything. Submitting a different `txHash` for an already `COMPLETED` payment returns `400`.

### Common failure cases

- The transaction has not propagated yet. The backend returns `Transaction not yet visible on-chain. Try again in a moment.` after its three retries. The Terminal can simply call again.
- The transaction does not credit the merchant. `Merchant address is not present in this transaction.` (SOL) or `No BREAL token transfer to merchant address found in this transaction.` (BREAL).
- The transaction credits less than the requested amount. `Insufficient amount transferred.` with the actual delta and the expected minimum.
- The transaction itself failed on-chain. `Transaction failed on-chain: <Solana error JSON>`.

The endpoint contract and request/response shapes are in the API reference above.

---

## QVAC Context Layer

[QVAC by Tether](https://docs.qvac.tether.io/) is positioned as a local-first AI SDK and ecosystem for private, local, and peer-to-peer AI applications. Prospera OS includes a QVAC-ready local context layer for payment intents. The current implementation uses deterministic local similarity logic and runs entirely in process. It does not call external AI APIs and is not production fraud detection. It is advisory only.

When `POST /payments/create` runs, the QVAC service compares the new intent against the merchant's recent payment history and attaches one of three signals to the payment:

- `NO_SIMILAR_PAYMENT` when nothing relevant is found.
- `POSSIBLE_DUPLICATE` when a recent payment looks very close to the new one.
- `REVIEW_RECOMMENDED` when there is partial overlap worth a glance.

### Module layout

```
src/qvac/
├── qvac.types.ts            shared types and IQvacProvider interface
├── local.qvac.provider.ts   first concrete provider (deterministic, local)
├── qvac.service.ts          thin wrapper around the active provider
└── qvac.module.ts           binds the provider through QVAC_PROVIDER_TOKEN
```

The provider pattern mirrors `IWdkProvider` in the wallet module. To plug in the actual `@qvac/sdk` runtime later, add a class that implements `IQvacProvider` and bind it under `QVAC_PROVIDER_TOKEN` in `QvacModule`. No other file changes.

### Stored fields

Four nullable columns are added to `payments`. They surface in the API response and on the dashboard.

| API field | DB column | Type | Notes |
|---|---|---|---|
| `qvacStatus` | `qvac_status` | TEXT | One of the three signal values above. |
| `qvacScore` | `qvac_score` | DOUBLE PRECISION | Integer score from the local provider, roughly 0 to 100. |
| `qvacReason` | `qvac_reason` | TEXT | Human-readable concatenation of the signals that fired. |
| `qvacMatchedPaymentId` | `qvac_matched_payment_id` | TEXT | The payment id of the closest match, when one exists. |

The migration is `prisma/migrations/20260508190000_add_qvac_fields_to_payment`. All four columns are nullable, so existing rows are unaffected. After pulling these changes, run:

```bash
npx prisma migrate deploy   # apply the new migration
npm run prisma:generate     # regenerate the Prisma client with the new fields
```

### How the local provider scores a candidate

`LocalQvacProvider` queries the merchant's last 100 payments from the past 24 hours and scores each candidate with a deterministic weighted sum:

| Signal | Weight |
|---|---|
| same merchant (precondition, all candidates qualify) | +10 |
| identical reference | +50 |
| identical amount | +25 |
| amount within 1% | +20 |
| same currency | +10 |
| description Jaccard >= 0.5 | +0 to +15 (proportional) |
| created within 10 minutes | +10 |
| created within 1 hour | +5 |

The highest-scoring candidate decides the result:

| Best score | Signal |
|---|---|
| >= 70 | `POSSIBLE_DUPLICATE` |
| >= 40 | `REVIEW_RECOMMENDED` |
| else | `NO_SIMILAR_PAYMENT` |

Description similarity uses bag-of-words Jaccard, not semantic embeddings.

#### Cross-asset safeguard

A real duplicate moves the same asset. When the matched payment uses a different currency (for example, the same numeric amount appears once in BREAL and once in SOL), the result is demoted from `POSSIBLE_DUPLICATE` to `REVIEW_RECOMMENDED` unless an identical operator-supplied `reference` is present. The reason string makes the asset mismatch explicit, so an operator can distinguish a true duplicate from "same number, different asset".

### Response shape

`POST /payments/create`, `GET /payments/:id`, and `GET /payments` return a nested `qvac` object alongside the existing payment fields:

```json
{
  "id": "uuid",
  "status": "PENDING",
  "currency": "BREAL",
  "amount": "1.50",
  "merchantAddress": "...",
  "qvac": {
    "status": "REVIEW_RECOMMENDED",
    "score": 55,
    "reason": "same merchant; same asset (BREAL); identical amount (1.5); created within 10 minutes",
    "matchedPaymentId": "..."
  }
}
```

`qvac` is `null` for payments created before the QVAC layer was deployed.

### Testing the layer

A quick manual flow to confirm the signal end to end:

1. Create a payment for a given amount and asset (for example, `0.05 BREAL` with reference `order-001`). The response's `qvac.status` should be `NO_SIMILAR_PAYMENT` if the merchant has no recent history.
2. Within a few minutes, create a second payment with the same amount and asset but a different reference (for example, `order-002`) and a similar description. The response's `qvac.status` should be `POSSIBLE_DUPLICATE` or `REVIEW_RECOMMENDED`, depending on how much overlap there is.
3. Create a third payment with the same numeric amount in a different asset (for example, `0.05 SOL`). The response should be `REVIEW_RECOMMENDED`, not `POSSIBLE_DUPLICATE`, and the `qvac.reason` should explicitly mention the asset mismatch (for example, "same numeric amount (0.05) but different asset (SOL vs BREAL)"). It can still be a strong duplicate when the operator passes an identical `reference`.
4. Open the dashboard. The QVAC column shows the signal as `CLEAR`, `REVIEW`, or `DUPLICATE`. The detail modal exposes `qvacStatus`, `qvacScore`, `qvacReason`, and `qvacMatchedPaymentId` for inspection.

### Limitations

- Advisory only. The signal never blocks payment creation, and a `POSSIBLE_DUPLICATE` payment still goes to PENDING and can be paid.
- Local and deterministic, not ML. Description matching is bag-of-words Jaccard.
- The 24h window, 1% amount tolerance, and threshold values are tuned for demo realism and may need adjustment for production traffic.
- Cross-merchant duplicates are out of scope. The SQL query filters by `merchantWalletId`.
- Failures in the QVAC step are logged and swallowed. A payment is too important to reject because the advisory layer broke.

This is not a production fraud engine. It is contextual review.

---

## Example Flows

### 1. Register and create a wallet

```bash
# Register
curl -X POST http://localhost:3000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"Alice123","name":"Alice"}'

# Create wallet (use the returned userId)
curl -X POST http://localhost:3000/api/v1/wallet/create \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

### 2. Fund a wallet (devnet only)

```bash
solana airdrop 1 <address> --url devnet
```

### 3. Check live balance

```bash
curl http://localhost:3000/api/v1/wallet/<userId>
```

### 4. Transfer SOL

```bash
curl -X POST http://localhost:3000/api/v1/wallet/transfer \
  -H "Content-Type: application/json" \
  -d '{
    "fromWalletId": "<alice-walletId>",
    "toAddress": "<bob-address>",
    "amount": "0.01",
    "description": "Payment to Bob"
  }'
```

Verify on-chain: `https://explorer.solana.com/tx/<txHash>?cluster=devnet`

### 5. Create and settle a payment with an internal wallet

```bash
# Bob creates a charge
curl -X POST http://localhost:3000/api/v1/payments/create \
  -H "Content-Type: application/json" \
  -d '{
    "merchantWalletId": "<bob-walletId>",
    "amount": "0.005",
    "description": "Coffee",
    "reference": "order-001"
  }'

# Alice pays it from her internal wallet (server-signed)
curl -X POST http://localhost:3000/api/v1/payments/pay \
  -H "Content-Type: application/json" \
  -d '{
    "paymentId": "<paymentId>",
    "fromWalletId": "<alice-walletId>"
  }'

# Check settlement
curl http://localhost:3000/api/v1/payments/<paymentId>
```

### 6. Confirm a payment settled by an external wallet

```bash
# Bob creates a BREAL charge
curl -X POST http://localhost:3000/api/v1/payments/create \
  -H "Content-Type: application/json" \
  -d '{
    "merchantWalletId": "<bob-walletId>",
    "amount": "1.5",
    "currency": "BREAL"
  }'

# Alice pays from Phantom or Solflare. The wallet returns a signature.

# The Terminal (or any caller) forwards the signature:
curl -X POST http://localhost:3000/api/v1/payments/<paymentId>/confirm-external \
  -H "Content-Type: application/json" \
  -d '{ "txHash": "<solana-signature>" }'

# Backend re-fetches the tx from SOLANA_RPC_URL, validates the recipient,
# the asset, and the amount, then marks the payment COMPLETED.
```

---

## Security Notes

### Mnemonic Encryption

Every Solana wallet mnemonic is encrypted with **AES-256-GCM** (authenticated encryption) before being stored in the database. The encryption key is derived from `WALLET_ENCRYPTION_KEY` via `scrypt` with an application-specific salt.

- The raw mnemonic never leaves the server process.
- The `encryptedSeed` column is never included in any API response.
- Decryption happens exclusively inside `SolanaWdkProvider.transfer()`, in memory, for the duration of the signing operation.
- GCM authentication tags prevent silent tampering with ciphertext in the database.

### Known MVP Limitations

| Limitation | Impact | Mitigation Path |
|---|---|---|
| `encryptedSeed` stored in PostgreSQL | DB compromise exposes encrypted seeds | Migrate to AWS KMS / HashiCorp Vault in production |
| `WALLET_ENCRYPTION_KEY` in `.env` | Key exposure decrypts all seeds | Use secrets management (e.g. AWS Secrets Manager) |
| No authentication on wallet/payment endpoints | Any caller can create wallets or payments | Add JWT auth guards (planned) |
| One active wallet per user | Cannot manage multiple wallet types | Extend with wallet type/label support |
| Payment expiry is lazy-enforced | Expired payments only detected on access | Add a scheduled job with `@nestjs/schedule` |

### Production Checklist

- [ ] Replace `scrypt + .env` key with a hardware-backed KMS
- [ ] Add JWT authentication and route guards
- [ ] Use a dedicated Solana RPC node (QuickNode, Helius, etc.)
- [ ] Enable TLS / HTTPS
- [ ] Set `NODE_ENV=production`
- [ ] Restrict CORS to known origins
- [ ] Add rate limiting (`@nestjs/throttler`)

> The broader product roadmap is documented in the [root README](../../README.md#next-steps).

---

## Scripts

| Command | Description |
|---|---|
| `npm run start:dev` | Start in watch mode (hot reload) |
| `npm run start` | Start without watch |
| `npm run build` | Compile TypeScript to `./dist` |
| `npm run start:prod` | Run compiled production build |
| `npm run prisma:migrate` | Create and apply a new migration |
| `npm run prisma:generate` | Regenerate Prisma Client |
| `npm run prisma:studio` | Open Prisma Studio (database GUI) |
| `npm run lint` | Lint with ESLint |
| `npm run format` | Format with Prettier |
| `npm test` | Run Jest test suite |
| `npm run test:watch` | Jest in watch mode |
| `npm run test:cov` | Jest with coverage |

---

## License

UNLICENSED. Private project. Contact the FinReal team for licensing inquiries.
