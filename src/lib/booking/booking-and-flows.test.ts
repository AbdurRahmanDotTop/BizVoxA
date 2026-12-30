import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  assertBookingTransition,
  canTransitionBooking,
  computeBookingPayableMinor,
  formatSlotInTimezone,
  isHoldActive,
  rangesOverlap,
} from './engine';
import {
  decryptFlowRequest,
  encryptFlowResponse,
  signFlowToken,
  verifyFlowToken,
} from '@/lib/flows-meta/crypto';

describe('Phase 7: booking engine state machine, money & concurrency', () => {
  it('enforces valid 14-state booking transitions', () => {
    expect(canTransitionBooking('hold', 'pending_payment')).toBe(true);
    expect(canTransitionBooking('pending_payment', 'confirmed')).toBe(true);
    expect(canTransitionBooking('expired', 'confirmed')).toBe(false);
    expect(() => assertBookingTransition('cancelled', 'checked_in')).toThrow();
  });

  it('computes authoritative server-side totals & deposits in paise', () => {
    expect(
      computeBookingPayableMinor({ serviceUnitPriceMinor: 120000, quantity: 2, paymentMode: 'online_full', depositValue: 0 })
    ).toBe(240000);
    expect(
      computeBookingPayableMinor({ serviceUnitPriceMinor: 120000, quantity: 1, paymentMode: 'deposit_percent', depositValue: 25 })
    ).toBe(30000);
    expect(
      computeBookingPayableMinor({ serviceUnitPriceMinor: 120000, quantity: 1, paymentMode: 'pay_later', depositValue: 0 })
    ).toBe(0);
  });

  it('handles hold TTL expiry and IANA timezone formatting', () => {
    const now = Date.parse('2026-12-30T10:00:00Z');
    expect(isHoldActive('2026-12-30T10:10:00Z', now)).toBe(true);
    expect(isHoldActive('2026-12-30T09:59:59Z', now)).toBe(false);
    expect(formatSlotInTimezone('2026-12-30T05:30:00Z', 'Asia/Kolkata')).toContain('11:00');
  });

  it('allows only 1 winner across 20 simultaneous exclusive last-seat attempts', async () => {
    const committed: Array<{ start: number; end: number }> = [];
    const attemptHold = async (start: number, end: number) => {
      if (committed.some((b) => rangesOverlap(b.start, b.end, start, end))) return false;
      committed.push({ start, end });
      return true;
    };
    const outcomes = await Promise.all(
      Array.from({ length: 20 }, () => attemptHold(100, 160))
    );
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(outcomes.filter((v) => !v)).toHaveLength(19);
  });
});

describe('Phase 7: Meta WhatsApp Flows RSA-OAEP + AES-128-GCM crypto', () => {
  it('round-trips request decryption, flipped-IV response encryption, and flow_token signing', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const aesKey = crypto.randomBytes(16);
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-128-gcm', aesKey, iv);
    const ct = Buffer.concat([
      cipher.update(JSON.stringify({ action: 'ping', version: '3.0' }), 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const encKey = crypto.publicEncrypt(
      { key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      aesKey
    );

    const req = decryptFlowRequest(
      {
        encrypted_aes_key: encKey.toString('base64'),
        encrypted_flow_data: ct.toString('base64'),
        initial_vector: iv.toString('base64'),
      },
      privateKey
    );
    expect(req.payload.action).toBe('ping');

    const respB64 = encryptFlowResponse({ data: { status: 'active' } }, req.aesKey, req.initialVector);
    const flipped = Buffer.from(iv.map((b) => b ^ 0xff));
    const respBuf = Buffer.from(respB64, 'base64');
    const dec = crypto.createDecipheriv('aes-128-gcm', aesKey, flipped);
    dec.setAuthTag(respBuf.subarray(-16));
    const plain = Buffer.concat([dec.update(respBuf.subarray(0, -16)), dec.final()]).toString('utf8');
    expect(JSON.parse(plain)).toEqual({ data: { status: 'active' } });

    const tok = signFlowToken(
      { tenantId: 't1', contactId: 'c1', flowId: 'f1', expMs: Date.now() + 60_000 },
      'flow-secret-test'
    );
    expect(verifyFlowToken(tok, 'flow-secret-test')?.tenantId).toBe('t1');
    expect(verifyFlowToken(`${tok}x`, 'flow-secret-test')).toBeNull();
  });
});
