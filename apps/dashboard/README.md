# FinReal Dashboard

Read-only operator dashboard for monitoring payments processed by the Prospera OS backend. Built with React and Vite. No authentication, no charts, no state library. The page loads, lists, filters, and inspects payments through `GET /payments` and `GET /payments/:id`. The backend stays the source of truth.

## What it shows

- Header with the current environment label (Solana Devnet, read-only).
- Summary cards: total payments, total volume by asset (BREAL and SOL), and the last 24 hours of completed volume by asset.
- Filters by status (`PENDING`, `COMPLETED`, `FAILED`, `EXPIRED`) and by asset (`BREAL`, `SOL`).
- Payments table with payment id, amount, asset, status, QVAC signal, transaction hash (linked to Solana Explorer), and timestamp.
- Click on any row to open a detail panel with the full payment record, including the QVAC analysis when present.

### QVAC signal

The dashboard surfaces the QVAC contextual signal returned by Prospera OS. The QVAC column shows operational context using short labels: `CLEAR` for `NO_SIMILAR_PAYMENT`, `REVIEW` for `REVIEW_RECOMMENDED`, and `DUPLICATE` for `POSSIBLE_DUPLICATE`. The detail modal exposes the underlying fields directly: `qvacStatus`, `qvacScore`, `qvacReason`, and `qvacMatchedPaymentId`.

QVAC is an internal review signal for operators. The payer never sees it. It is advisory only and does not block payment creation. See the QVAC Context Layer section in the root README and the backend README for how the signal is computed.

## Run

The dashboard expects the backend to be running locally and serving the REST API at the URL configured in `VITE_API_BASE_URL` (default: `http://localhost:3000/api/v1`).

```bash
cd apps/dashboard
npm install
npm run dev
```

The dev server listens on `http://localhost:5174` (so it doesn't collide with the Terminal's `5173`).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | `http://localhost:3000/api/v1` | Base URL of the Prospera OS API. |

Set it in `apps/dashboard/.env` if you point the dashboard at a non-local backend.

## Backend dependency

The dashboard consumes `GET /api/v1/payments` (list, paginated, with optional `status` and `currency` filters) and `GET /api/v1/payments/:id` (detail). Both are read-only. No payments are ever created, modified, or settled from the dashboard.

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Vite dev server on port 5174. |
| `npm run build` | `tsc && vite build`. Produces a static bundle in `dist/`. |
| `npm run preview` | Serve the production build locally. |
