import { useState, useEffect, useRef } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { useWallet, useConnection } from '@solana/wallet-adapter-react'
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui'
import {
  Transaction,
  PublicKey,
  SystemProgram,
  LAMPORTS_PER_SOL,
} from '@solana/web3.js'
import { encodeURL } from '@solana/pay'
import BigNumber from 'bignumber.js'
import {
  createTransferInstruction,
  createAssociatedTokenAccountInstruction,
  getAssociatedTokenAddress,
  getAccount,
} from '@solana/spl-token'
// NOTE: usePaymentDetection is intentionally no longer imported here.
// The hook still lives at ./hooks/usePaymentDetection so we don't delete it,
// but the Terminal now relies on the backend (Prospera OS) as the source of
// truth for payment state. See ./lib/api.ts and the polling loop below.
// import { usePaymentDetection } from './hooks/usePaymentDetection'
import {
  createPayment,
  getPayment,
  confirmExternalPayment,
  type Payment,
  type Asset,
} from './lib/api'
import {
  TOKEN_MINT,
  TOKEN_DECIMALS,
  MERCHANT_ADDRESS,
  // MERCHANT_ATA is intentionally NOT imported here - see config.ts.
  // The Terminal now derives the recipient ATA at runtime from
  // payment.merchantAddress so the on-chain transfer matches what the
  // backend's confirm-external verifier expects.
  PAYMENT_TIMEOUT_SEC,
  BACKEND_POLL_INTERVAL_MS,
} from './config'

// -- Types ---------------------------------------------------------------------

type Screen = 'idle' | 'awaiting' | 'success' | 'failed'

interface AssetSpec {
  symbol:    Asset
  label:     string
  decimals:  number
  color:     string
}

const ASSETS: Record<Asset, AssetSpec> = {
  BREAL: {
    symbol:   'BREAL',
    label:    'BREAL',
    decimals: TOKEN_DECIMALS,
    color:    '#22d3ee',
  },
  SOL: {
    symbol:   'SOL',
    label:    'SOL',
    decimals: 9,
    color:    '#a78bfa',
  },
}

const DEFAULT_ASSET: Asset = 'BREAL'

// -- Helpers -------------------------------------------------------------------

const shorten = (s: string, n = 6) => `${s.slice(0, n)}...${s.slice(-n)}`

const fmt = (n: number, decimals: number = TOKEN_DECIMALS) =>
  n.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: decimals,
  })

function buildSolanaPayUrl(
  amount:    number,
  recipient: string,
  asset:     Asset,
): string {
  const url = encodeURL({
    recipient:  new PublicKey(recipient),
    splToken:   asset === 'BREAL' ? new PublicKey(TOKEN_MINT) : undefined,
    amount:     new BigNumber(amount),
    label:      asset === 'BREAL' ? 'BReal ATM' : 'BReal ATM (SOL demo)',
    message:    asset === 'BREAL'
                  ? 'Payment via BReal Terminal'
                  : 'SOL demo payment via BReal Terminal',
  })
  return url.toString()
}

// -- Component -----------------------------------------------------------------

export default function App() {
  const [screen, setScreen]             = useState<Screen>('idle')
  const [inputAmount, setInputAmount]   = useState('')
  const [parsedAmount, setParsedAmount] = useState(0)
  const [error, setError]               = useState('')
  const [elapsed, setElapsed]           = useState(0)
  const [isSending, setIsSending]       = useState(false)
  const [finalTx, setFinalTx]           = useState<string | null>(null)

  const [payment, setPayment]           = useState<Payment | null>(null)
  const [isCreating, setIsCreating]     = useState(false)

  const [selectedAsset, setSelectedAsset] = useState<Asset>(DEFAULT_ASSET)
  const assetSpec = ASSETS[selectedAsset]

  const [backendStatus, setBackendStatus] =
    useState<'idle' | 'creating' | 'polling' | 'completed' | 'failed' | 'expired' | 'error' | 'timeout'>('idle')

  const creatingRef = useRef(false)

  const { connection }                              = useConnection()
  const { publicKey, connected, sendTransaction }   = useWallet()

  // -- Backend polling loop ---------------------------------------------------

  const pollTimerRef    = useRef<ReturnType<typeof setInterval> | null>(null)
  const pollTimeoutRef  = useRef<ReturnType<typeof setTimeout>  | null>(null)

  useEffect(() => {
    if (screen !== 'awaiting' || !payment) return

    let cancelled = false

    const stopPolling = () => {
      cancelled = true
      if (pollTimerRef.current)   clearInterval(pollTimerRef.current)
      if (pollTimeoutRef.current) clearTimeout(pollTimeoutRef.current)
      pollTimerRef.current   = null
      pollTimeoutRef.current = null
    }

    const tick = async () => {
      try {
        const latest = await getPayment(payment.id)
        if (cancelled) return
        setPayment(latest)

        if (latest.status === 'COMPLETED') {
          setBackendStatus('completed')
          setFinalTx(latest.txHash)
          setScreen('success')
          stopPolling()
        } else if (latest.status === 'FAILED') {
          setBackendStatus('failed')
          setScreen('failed')
          stopPolling()
        } else if (latest.status === 'EXPIRED') {
          setBackendStatus('expired')
          setScreen('failed')
          stopPolling()
        } else {
          setBackendStatus('polling')
        }
      } catch (err) {
        if (!cancelled) setBackendStatus('error')
        // eslint-disable-next-line no-console
        console.warn('[poll] getPayment failed:', err)
      }
    }

    setBackendStatus('polling')
    void tick()
    pollTimerRef.current = setInterval(tick, BACKEND_POLL_INTERVAL_MS)

    pollTimeoutRef.current = setTimeout(() => {
      if (cancelled) return
      console.warn(
        `[poll] giving up after ${PAYMENT_TIMEOUT_SEC}s - no terminal status from backend`,
      )
      setBackendStatus('timeout')
      setScreen('failed')
      stopPolling()
    }, PAYMENT_TIMEOUT_SEC * 1_000)

    return stopPolling
  }, [screen, payment?.id])

  // -- Countdown --------------------------------------------------------------

  useEffect(() => {
    if (screen !== 'awaiting') { setElapsed(0); return }
    const t = setInterval(() => setElapsed(e => e + 1), 1_000)
    return () => clearInterval(t)
  }, [screen])

  // -- Handlers ---------------------------------------------------------------

  const handleGenerate = async () => {
    if (creatingRef.current) return
    const val = parseFloat(inputAmount.replace(',', '.'))
    if (isNaN(val) || val <= 0) {
      setError('INVALID AMOUNT - ENTER A POSITIVE NUMBER')
      return
    }
    creatingRef.current = true
    setError('')
    setIsCreating(true)
    setBackendStatus('creating')
    try {
      const created = await createPayment(val.toString(), selectedAsset)
      setPayment(created)
      setParsedAmount(val)
      setScreen('awaiting')
    } catch (err: any) {
      const msg = (err?.message ?? 'FAILED TO CREATE PAYMENT').toUpperCase().slice(0, 72)
      setError(msg)
      setBackendStatus('error')
    } finally {
      creatingRef.current = false
      setIsCreating(false)
    }
  }

  // CHANGED (Phase 4): after the wallet broadcasts the tx, the Terminal
  // forwards the resulting signature to POST /payments/:id/confirm-external.
  // The backend verifies it on-chain and flips the payment to COMPLETED.
  // The polling loop drives the UI - we deliberately do NOT touch `screen`.
  //
  // CHANGED (Phase 4.1): the BREAL recipient ATA is now derived at runtime
  // from `payment.merchantAddress`, not the legacy hardcoded MERCHANT_ATA.
  // If the recipient ATA does not exist on-chain we prepend a creation
  // instruction so the transfer succeeds atomically.
  const handlePayFromWallet = async () => {
    if (!payment)   { setError('NO PAYMENT IN FLIGHT');     return }
    if (!publicKey) { setError('CONNECT YOUR WALLET FIRST'); return }
    setIsSending(true)
    setError('')
    try {
      const paymentAsset: Asset = (payment.currency as Asset) ?? selectedAsset

      let sig: string
      let blockhash: string
      let lastValidBlockHeight: number

      if (paymentAsset === 'SOL') {
        const recipient = new PublicKey(
          payment.merchantAddress ?? MERCHANT_ADDRESS,
        )
        const lamports = BigInt(Math.round(parsedAmount * LAMPORTS_PER_SOL))

        const tx = new Transaction().add(
          SystemProgram.transfer({
            fromPubkey: publicKey,
            toPubkey:   recipient,
            lamports,
          }),
        )
        const latest = await connection.getLatestBlockhash()
        blockhash             = latest.blockhash
        lastValidBlockHeight  = latest.lastValidBlockHeight
        tx.recentBlockhash    = blockhash
        tx.feePayer           = publicKey

        sig = await sendTransaction(tx, connection)
      } else {
        // ── BREAL / SPL ─────────────────────────────────────────────────────
        //
        // BUG FIX (Phase 4.1): the recipient token account MUST be the ATA
        // owned by the merchant wallet that the backend recorded for THIS
        // payment, not a hard-coded MERCHANT_ATA. Otherwise the backend's
        // confirm-external check rejects the tx because the SPL transfer
        // doesn't credit `payment.merchantAddress`.
        //
        //   payerAta     = ATA(TOKEN_MINT, payer publicKey)
        //   recipientAta = ATA(TOKEN_MINT, payment.merchantAddress)
        //
        // If `recipientAta` does not yet exist on-chain we prepend
        // `createAssociatedTokenAccountInstruction` to the same transaction.
        // The payer pays the rent for ATA creation (~0.00204 SOL).
        const mintKey = new PublicKey(TOKEN_MINT)

        // payment.merchantAddress is the merchant's WALLET address (SOL
        // account, NOT an ATA). Required for BREAL settlement. The legacy
        // MERCHANT_ADDRESS constant is only a last-resort fallback for the
        // theoretical case where the backend response omits the field.
        const merchantOwnerAddr = payment.merchantAddress ?? MERCHANT_ADDRESS
        const merchantOwner     = new PublicKey(merchantOwnerAddr)

        const payerAta     = await getAssociatedTokenAddress(mintKey, publicKey)
        const recipientAta = await getAssociatedTokenAddress(mintKey, merchantOwner)

        // Payer must hold a BREAL token account with sufficient balance.
        let payerAcct
        try {
          payerAcct = await getAccount(connection, payerAta)
        } catch {
          setError(`NO ${ASSETS[paymentAsset].label} TOKEN ACCOUNT FOUND IN CONNECTED WALLET`)
          return
        }

        const rawAmt = BigInt(Math.round(parsedAmount * 10 ** TOKEN_DECIMALS))
        if (payerAcct.amount < rawAmt) {
          const bal = Number(payerAcct.amount) / 10 ** TOKEN_DECIMALS
          setError(`INSUFFICIENT BALANCE - WALLET HAS ${bal.toFixed(6)} ${ASSETS[paymentAsset].label}`)
          return
        }

        // Build the transaction: optional ATA creation, then the SPL transfer.
        const tx = new Transaction()

        const recipientAtaInfo = await connection.getAccountInfo(recipientAta)
        if (!recipientAtaInfo) {
          // ATA doesn't exist yet - create it in the same tx so the transfer
          // succeeds atomically. Payer covers rent; owner is the merchant.
          tx.add(
            createAssociatedTokenAccountInstruction(
              publicKey,        // payer (rent)
              recipientAta,     // ATA address
              merchantOwner,    // owner of the ATA
              mintKey,          // SPL mint
            ),
          )
        }

        tx.add(
          createTransferInstruction(payerAta, recipientAta, publicKey, rawAmt),
        )

        const latest = await connection.getLatestBlockhash()
        blockhash             = latest.blockhash
        lastValidBlockHeight  = latest.lastValidBlockHeight
        tx.recentBlockhash    = blockhash
        tx.feePayer           = publicKey

        sig = await sendTransaction(tx, connection)
      }

      await connection.confirmTransaction(
        { signature: sig, blockhash, lastValidBlockHeight },
        'confirmed',
      )
      setFinalTx(prev => prev ?? sig)

      // Phase 4: submit the signature to the backend. Polling loop is the
      // actual UI driver - a successful confirmExternal makes the very next
      // GET /payments/:id return COMPLETED.
      try {
        await confirmExternalPayment(payment.id, sig)
      } catch (confirmErr: any) {
        const msg = (confirmErr?.message ?? 'CONFIRMATION REJECTED BY BACKEND')
          .toUpperCase().slice(0, 72)
        setError(msg)
      }
    } catch (err: any) {
      if (err?.name === 'WalletSignTransactionError') {
        setError('TRANSACTION CANCELLED')
      } else {
        setError((err?.message ?? 'TRANSACTION FAILED').toUpperCase().slice(0, 72))
      }
    } finally {
      setIsSending(false)
    }
  }

  const handleReset = () => {
    setScreen('idle')
    setInputAmount('')
    setParsedAmount(0)
    setError('')
    setFinalTx(null)
    setElapsed(0)
    setPayment(null)
    setBackendStatus('idle')
    setIsCreating(false)
    creatingRef.current = false
    setSelectedAsset(DEFAULT_ASSET)
  }

  // -- Derived ----------------------------------------------------------------

  const remaining     = Math.max(0, PAYMENT_TIMEOUT_SEC - elapsed)
  const progressPct   = Math.min(100, (elapsed / PAYMENT_TIMEOUT_SEC) * 100)
  const qrRecipient   = payment?.merchantAddress ?? MERCHANT_ADDRESS
  const paymentAsset: Asset = (payment?.currency as Asset) ?? selectedAsset
  const paymentAssetSpec = ASSETS[paymentAsset]
  const solanaPayUrl  = parsedAmount > 0
    ? buildSolanaPayUrl(parsedAmount, qrRecipient, paymentAsset)
    : ''
  const explorerUrl   = finalTx
    ? `https://explorer.solana.com/tx/${finalTx}?cluster=devnet`
    : null

  const statusLabel =
    backendStatus === 'idle'      ? 'INITIALIZING...'      :
    backendStatus === 'creating'  ? 'CREATING PAYMENT...'  :
    backendStatus === 'polling'   ? 'AWAITING PAYMENT'     :
    backendStatus === 'completed' ? 'PAYMENT CONFIRMED'    :
    backendStatus === 'failed'    ? 'PAYMENT FAILED'       :
    backendStatus === 'expired'   ? 'PAYMENT EXPIRED'      :
    backendStatus === 'timeout'   ? 'TIMED OUT - NO RESPONSE FROM BACKEND' :
    backendStatus === 'error'     ? 'BACKEND ERROR - RETRYING' :
    'CHECKING...'

  // -- Render -----------------------------------------------------------------

  return (
    <div className="terminal">

      <div className="t-header">
        &diams; B R E A L &nbsp; P A Y &nbsp; T E R M I N A L &diams;
      </div>

      <div className="t-meta">
        <div className="t-meta-cell">
          <div className="t-label">MERCHANT</div>
          <div className="t-value">{shorten(MERCHANT_ADDRESS)}</div>
        </div>
        <div className="t-meta-cell">
          <div className="t-label">NETWORK</div>
          <div className="t-value">SOLANA DEVNET</div>
        </div>
        <div className="t-meta-cell">
          <div className="t-label">ASSET</div>
          <div className="t-value" style={{ color: paymentAssetSpec.color }}>
            {paymentAssetSpec.label}
          </div>
        </div>
        <div className="t-meta-cell">
          <div className="t-label">STATE</div>
          <div
            className="t-value"
            style={{
              color:
                screen === 'success' ? '#4ade80' :
                screen === 'failed'  ? '#f87171' :
                '#f59e0b',
            }}
          >
            {screen.toUpperCase()}
          </div>
        </div>
      </div>

      {screen === 'idle' && (
        <div className="t-body">
          <div className="t-prompt">SELECT ASSET</div>
          <div
            style={{
              display: 'flex',
              gap: 10,
              padding: '0 20px 12px',
              justifyContent: 'center',
            }}
          >
            {(Object.keys(ASSETS) as Asset[]).map(a => {
              const spec = ASSETS[a]
              const active = selectedAsset === a
              return (
                <button
                  key={a}
                  type="button"
                  className="t-btn"
                  style={{
                    flex: 1,
                    maxWidth: 160,
                    borderColor: active ? spec.color : undefined,
                    color:       active ? spec.color : undefined,
                    opacity:     active ? 1 : 0.55,
                  }}
                  onClick={() => { setSelectedAsset(a); setError('') }}
                  disabled={isCreating}
                  aria-pressed={active}
                >
                  [ {spec.label}{a === 'SOL' ? ' (DEMO)' : ''} ]
                </button>
              )
            })}
          </div>

          <div className="t-prompt">
            ENTER PAYMENT AMOUNT (
            <span style={{ color: assetSpec.color }}>{assetSpec.label}</span>)
          </div>

          <div className="t-input-box">
            <span style={{ opacity: 0.5, fontSize: 18 }}>&gt;</span>
            <input
              type="number"
              value={inputAmount}
              onChange={e => { setInputAmount(e.target.value); setError('') }}
              onKeyDown={e => e.key === 'Enter' && handleGenerate()}
              placeholder="0.00"
              min="0"
              step="0.01"
              autoFocus
            />
            <span
              style={{
                opacity: 0.55,
                fontSize: 13,
                color: assetSpec.color,
              }}
            >
              {assetSpec.label}
            </span>
          </div>

          {error
            ? <div className="t-error">&#x2717; {error}</div>
            : isCreating
              ? <div className="t-error" style={{ color: '#f59e0b' }}>
                  CREATING PAYMENT ON BACKEND...
                </div>
              : <div className="t-error" />
          }

          <button
            className="t-btn"
            onClick={handleGenerate}
            disabled={isCreating}
            aria-busy={isCreating}
          >
            {isCreating ? '[ CREATING PAYMENT... ]' : '[ GENERATE PAYMENT REQUEST ]'}
          </button>
        </div>
      )}

      {screen === 'awaiting' && (
        <>
          <div className="t-amount-bar">
            <div className="t-label">PAYMENT AMOUNT</div>
            <div
              className="t-amount-large"
              style={{ color: paymentAssetSpec.color }}
            >
              {fmt(parsedAmount, paymentAssetSpec.decimals)} {paymentAssetSpec.label}
            </div>
          </div>

          <div className="t-qr-section">
            <div className="t-label">SCAN WITH SOLANA PAY WALLET</div>
            <div className="t-qr-frame">
              <QRCodeSVG
                value={solanaPayUrl}
                size={200}
                level="M"
                includeMargin={false}
              />
            </div>
          </div>

          <hr className="t-divider" />

          <div className="t-wallet-section">
            <div className="t-label" style={{ marginBottom: 10 }}>
              OR PAY WITH BROWSER WALLET
            </div>
            <WalletMultiButton />
            {connected && publicKey && (
              <>
                <div
                  className="t-label"
                  style={{ margin: '8px 0 4px', fontSize: 10 }}
                >
                  CONNECTED: {shorten(publicKey.toBase58())}
                </div>
                <button
                  className="t-btn"
                  style={{
                    marginTop: 6,
                    borderColor: paymentAssetSpec.color,
                    color:       paymentAssetSpec.color,
                  }}
                  onClick={handlePayFromWallet}
                  disabled={isSending}
                >
                  {isSending
                    ? '[ SENDING... ]'
                    : `[ PAY ${fmt(parsedAmount, paymentAssetSpec.decimals)} ${paymentAssetSpec.label} ]`
                  }
                </button>
              </>
            )}
            {error && <div className="t-error">&#x2717; {error}</div>}
          </div>

          <div className="t-status-bar">
            <span>
              <span className="t-dot" />
              {statusLabel}
            </span>
            <span style={{ opacity: 0.7 }}>
              {String(Math.floor(remaining / 60)).padStart(2, '0')}
              :{String(remaining % 60).padStart(2, '0')}
            </span>
          </div>

          <div className="t-progress-track">
            <div
              className="t-progress-fill"
              style={{ width: `${100 - progressPct}%` }}
            />
          </div>

          <div style={{ padding: '12px 20px' }}>
            <button className="t-btn t-btn-ghost" onClick={handleReset}>
              [ CANCEL ]
            </button>
          </div>
        </>
      )}

      {screen === 'success' && (
        <div className="t-result">
          <div className="t-result-icon t-success">&#x2713;</div>
          <div className="t-result-title t-success">PAYMENT CONFIRMED</div>
          <div
            className="t-result-amount"
            style={{ color: paymentAssetSpec.color }}
          >
            {fmt(parsedAmount, paymentAssetSpec.decimals)} {paymentAssetSpec.label}
          </div>

          {finalTx && (
            <div className="t-result-tx">
              <div className="t-label">TRANSACTION</div>
              <div className="t-value" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                {finalTx}
              </div>
            </div>
          )}

          {explorerUrl && (
            <button
              className="t-btn"
              style={{ marginBottom: 8 }}
              onClick={() => window.open(explorerUrl, '_blank')}
            >
              [ VIEW ON EXPLORER ]
            </button>
          )}
          <button className="t-btn t-btn-ghost" onClick={handleReset}>
            [ NEW PAYMENT ]
          </button>
        </div>
      )}

      {screen === 'failed' && (
        <div className="t-result">
          <div className="t-result-icon t-fail">&#x2717;</div>
          <div className="t-result-title t-fail">
            {backendStatus === 'expired' ? 'PAYMENT EXPIRED'
              : backendStatus === 'timeout' ? 'PAYMENT TIMED OUT'
              : 'PAYMENT FAILED'}
          </div>
          <div
            style={{ opacity: 0.6, marginBottom: 28, fontSize: 12, letterSpacing: 1 }}
          >
            {backendStatus === 'expired'
              ? `NO PAYMENT RECEIVED WITHIN ${PAYMENT_TIMEOUT_SEC}S`
              : backendStatus === 'timeout'
                ? `NO RESPONSE FROM BACKEND WITHIN ${PAYMENT_TIMEOUT_SEC}S - STOPPED POLLING`
                : 'THE BACKEND REPORTED A FAILED PAYMENT'}
          </div>
          <button className="t-btn" onClick={handleReset}>
            [ TRY AGAIN ]
          </button>
        </div>
      )}

      <div className="t-footer">
        SOLANA DEVNET &nbsp;&middot;&nbsp; MINT {shorten(TOKEN_MINT, 8)}
      </div>

    </div>
  )
}
