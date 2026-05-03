/**
 * SolanaWdkProvider – Prospera
 * ─────────────────────────────────────────────────────────────────────────────
 * Real WDK implementation for the Solana blockchain.
 * Uses @tetherto/wdk-wallet-solana as the core SDK.
 *
 * Active when WDK_PROVIDER=solana in the environment.
 *
 * Required env vars:
 *   WALLET_ENCRYPTION_KEY  – arbitrary secret used to derive the AES-256-GCM key
 *   SOLANA_RPC_URL         – Solana JSON-RPC endpoint (devnet / mainnet)
 */

import * as crypto from 'crypto';
import { Logger } from '@nestjs/common';
import * as bip39 from 'bip39';
import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
import WalletManagerSolana from '@tetherto/wdk-wallet-solana';

import {
  IWdkProvider,
  WdkBalance,
  WdkTransferRequest,
  WdkTransferResult,
  WdkWallet,
  VerifyIncomingTransferRequest,
  VerifyIncomingTransferResult,
} from './wdk.interface';
import { toBaseUnits } from '../assets';

const CIPHER_ALGORITHM = 'aes-256-gcm';
const KDF_SALT = 'prospera-wdk-solana-v1';
const ENCRYPTED_SEED_SEPARATOR = ':';

export class SolanaWdkProvider implements IWdkProvider {
  private readonly logger = new Logger(SolanaWdkProvider.name);
  private readonly aesKey: Buffer;
  private readonly rpcUrl: string;

  constructor() {
    const rawKey = process.env.WALLET_ENCRYPTION_KEY;
    if (!rawKey || rawKey.trim().length < 16) {
      throw new Error(
        'SolanaWdkProvider requires WALLET_ENCRYPTION_KEY (min 16 chars) in the environment.',
      );
    }

    this.rpcUrl =
      process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';

    this.aesKey = crypto.scryptSync(rawKey, KDF_SALT, 32) as Buffer;

    this.logger.log(
      `SolanaWdkProvider initialized | network=${this.resolveNetwork()}`,
    );
  }

  private resolveNetwork(): string {
    if (this.rpcUrl.includes('devnet')) return 'solana-devnet';
    if (this.rpcUrl.includes('testnet')) return 'solana-testnet';
    if (this.rpcUrl.includes('mainnet')) return 'solana-mainnet';
    return 'solana-custom';
  }

  private encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(CIPHER_ALGORITHM, this.aesKey, iv);

    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);

    const authTag = cipher.getAuthTag();

    return [
      iv.toString('hex'),
      authTag.toString('hex'),
      encrypted.toString('hex'),
    ].join(ENCRYPTED_SEED_SEPARATOR);
  }

  private decrypt(encryptedText: string): string {
    const parts = encryptedText.split(ENCRYPTED_SEED_SEPARATOR);
    if (parts.length !== 3) {
      throw new Error(
        'Invalid encryptedSeed format. Expected "<iv>:<authTag>:<ciphertext>".',
      );
    }

    const [ivHex, authTagHex, ciphertextHex] = parts;
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const ciphertext = Buffer.from(ciphertextHex, 'hex');

    const decipher = crypto.createDecipheriv(CIPHER_ALGORITHM, this.aesKey, iv);
    decipher.setAuthTag(authTag);

    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
  }

  private buildManager(mnemonic: string): WalletManagerSolana {
    return new WalletManagerSolana(mnemonic, {
      rpcUrl: this.rpcUrl,
    });
  }

  // ─── IWdkProvider implementation ──────────────────────────────────────────

  async createWallet(userId: string): Promise<WdkWallet> {
    const mnemonic = bip39.generateMnemonic(128);
    const manager = this.buildManager(mnemonic);
    const account = await manager.getAccount(0);
    const address = await account.getAddress();
    const encryptedSeed = this.encrypt(mnemonic);

    this.logger.log(
      `Wallet created | userId=${userId} | address=${address} | network=${this.resolveNetwork()}`,
    );

    return {
      externalId: address,
      address,
      metadata: {
        encryptedSeed,
        network: this.resolveNetwork(),
        provider: 'wdk-solana',
        accountIndex: 0,
        derivationPath: "m/44'/501'/0'/0'",
      },
    };
  }

  async getBalance(address: string): Promise<WdkBalance> {
    const connection = new Connection(this.rpcUrl, 'confirmed');
    const pubKey = new PublicKey(address);

    const lamports = await connection.getBalance(pubKey);
    const sol = (lamports / LAMPORTS_PER_SOL).toFixed(9);

    return {
      amount: sol,
      currency: 'SOL',
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Sends SOL or an SPL token from one address to another.
   *
   *   tokenMint set    -> SPL transfer via account.transfer()
   *   tokenMint absent -> native SOL via account.sendTransaction()
   */
  async transfer(request: WdkTransferRequest): Promise<WdkTransferResult> {
    const {
      fromAddress, toAddress, amount, currency,
      encryptedSeed, tokenMint, tokenDecimals,
    } = request;

    if (!encryptedSeed) {
      throw new Error(
        'SolanaWdkProvider.transfer() requires WdkTransferRequest.encryptedSeed.',
      );
    }

    const mnemonic = this.decrypt(encryptedSeed);
    const manager = this.buildManager(mnemonic);
    const account = await manager.getAccount(0);

    const derivedAddress = await account.getAddress();
    if (derivedAddress !== fromAddress) {
      throw new Error(
        `Address mismatch: DB has ${fromAddress} but derived key gives ${derivedAddress}.`,
      );
    }

    if (tokenMint) {
      if (typeof tokenDecimals !== 'number') {
        throw new Error(
          'SolanaWdkProvider.transfer(): tokenDecimals is required when tokenMint is set.',
        );
      }

      const rawAmount = toBaseUnits(amount, tokenDecimals);
      const result = await account.transfer({
        token:     tokenMint,
        recipient: toAddress,
        amount:    rawAmount,
      });

      this.logger.log(
        `SPL transfer sent | from=${fromAddress} -> to=${toAddress} | ` +
          `${amount} ${currency} | mint=${tokenMint} | tx=${result.hash}`,
      );

      return {
        txHash:    result.hash,
        status:    'pending',
        timestamp: new Date().toISOString(),
      };
    }

    const lamports = BigInt(Math.round(parseFloat(amount) * LAMPORTS_PER_SOL));
    const result = await account.sendTransaction({ to: toAddress, value: lamports });

    this.logger.log(
      `SOL transfer sent | from=${fromAddress} -> to=${toAddress} | ` +
        `${amount} SOL | tx=${result.hash}`,
    );

    return {
      txHash:    result.hash,
      status:    'pending',
      timestamp: new Date().toISOString(),
    };
  }

  // ─── External-payment verification (Phase 4) ────────────────────────────────
  //
  // Confirms a transaction broadcast by an external wallet (Phantom/Solflare
  // etc.) actually credited the merchant. We trust nothing the frontend sends
  // except the signature itself — every other parameter is re-derived from
  // the on-chain transaction.
  //
  //   SOL -> uses pre/postBalances on the merchant account index.
  //   SPL -> uses pre/postTokenBalances filtered by (owner=merchant, mint=token).
  //
  // RPCs can lag a beat behind the wallet's "confirmed" callback, so we retry
  // a few times before giving up. Total max wait is small (3 x 1 s).
  async verifyIncomingTransfer(
    request: VerifyIncomingTransferRequest,
  ): Promise<VerifyIncomingTransferResult> {
    const {
      txHash, toAddress, expectedAmount, currency, tokenMint, tokenDecimals,
    } = request;

    if (!txHash || txHash.trim().length < 8) {
      return { ok: false, reason: 'txHash is missing or too short.' };
    }

    const connection = new Connection(this.rpcUrl, 'confirmed');

    let tx: Awaited<ReturnType<typeof connection.getTransaction>> = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        tx = await connection.getTransaction(txHash, {
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        });
      } catch (err) {
        this.logger.warn(
          `[verify] getTransaction attempt ${attempt} failed: ${(err as Error).message}`,
        );
      }
      if (tx) break;
      await new Promise(r => setTimeout(r, 1_000));
    }

    if (!tx) {
      return {
        ok:     false,
        reason: 'Transaction not yet visible on-chain. Try again in a moment.',
      };
    }
    if (tx.meta?.err) {
      return {
        ok:     false,
        reason: `Transaction failed on-chain: ${JSON.stringify(tx.meta.err)}`,
      };
    }

    // Build a flat account-key array that works for both legacy and v0 txs.
    const message = tx.transaction.message as unknown as {
      accountKeys?: Array<{ toBase58: () => string } | string>;
      getAccountKeys?: () => { staticAccountKeys: PublicKey[] };
    };
    const keys: string[] = [];
    if (typeof message.getAccountKeys === 'function') {
      for (const k of message.getAccountKeys().staticAccountKeys) {
        keys.push(k.toBase58());
      }
    } else if (Array.isArray(message.accountKeys)) {
      for (const k of message.accountKeys) {
        keys.push(typeof k === 'string' ? k : k.toBase58());
      }
    }

    // ── Native SOL ─────────────────────────────────────────────────────────
    if (currency === 'SOL') {
      const idx = keys.indexOf(toAddress);
      if (idx < 0) {
        return {
          ok:     false,
          reason: 'Merchant address is not present in this transaction.',
        };
      }
      const pre  = BigInt(tx.meta!.preBalances[idx]  ?? 0);
      const post = BigInt(tx.meta!.postBalances[idx] ?? 0);
      const delta = post - pre;
      const expected = toBaseUnits(expectedAmount, 9);
      if (delta < expected) {
        return {
          ok:     false,
          reason:
            `Insufficient amount transferred. ` +
            `Merchant received ${delta.toString()} lamports, expected >= ${expected.toString()}.`,
        };
      }
      return { ok: true, receivedRaw: delta.toString() };
    }

    // ── SPL token (BREAL etc.) ─────────────────────────────────────────────
    if (!tokenMint || typeof tokenDecimals !== 'number') {
      return {
        ok:     false,
        reason: 'tokenMint and tokenDecimals are required for SPL verification.',
      };
    }
    const post = (tx.meta?.postTokenBalances ?? []).find(
      b => b.owner === toAddress && b.mint === tokenMint,
    );
    if (!post) {
      return {
        ok:     false,
        reason: `No ${currency} token transfer to merchant address found in this transaction.`,
      };
    }
    const pre = (tx.meta?.preTokenBalances ?? []).find(
      b => b.accountIndex === post.accountIndex,
    );
    const preAmount  = BigInt(pre?.uiTokenAmount?.amount ?? '0');
    const postAmount = BigInt(post.uiTokenAmount.amount);
    const delta      = postAmount - preAmount;
    const expected   = toBaseUnits(expectedAmount, tokenDecimals);
    if (delta < expected) {
      return {
        ok:     false,
        reason:
          `Insufficient SPL amount transferred. ` +
          `Merchant received ${delta.toString()} base units, expected >= ${expected.toString()}.`,
      };
    }
    return { ok: true, receivedRaw: delta.toString() };
  }
}
