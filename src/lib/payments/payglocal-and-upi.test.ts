import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import {
  buildPayGlocalJws,
  mapPayGlocalStatus,
  verifyPayGlocalDigest,
} from './payglocal';
import {
  buildUpiDeepLink,
  detectSafeImageFormat,
  UpiVpaSchema,
} from './upi-qr';

describe('PayGlocal Adapter & Manual UPI/QR Guards', () => {
  it('builds a verifiable RS256 PayGlocal JWS token with SHA-256 request digest', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const payload = JSON.stringify({ merchantTxnId: 'txn_1', paymentData: { totalAmount: '999.00', txnCurrency: 'INR' } });
    const jws = buildPayGlocalJws({
      merchantId: 'mid_test',
      keyId: 'kid_test',
      privateKeyPem: privateKey,
      payloadJson: payload,
      iatMs: 1_700_000_000_000,
    });
    const parts = jws.split('.');
    expect(parts.length).toBe(3);
    const verified = crypto
      .createVerify('RSA-SHA256')
      .update(`${parts[0]}.${parts[1]}`, 'utf8')
      .verify(publicKey, Buffer.from(parts[2], 'base64url'));
    expect(verified).toBe(true);
  });

  it('verifies PayGlocal x-gl-digest HMAC-SHA256 timing-safely and maps all statuses', () => {
    const secret = 'gl_wh_secret_123';
    const raw = '{"gid":"gl_1","status":"SENT_FOR_CAPTURE"}';
    const hex = crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex');
    const b64 = crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('base64');

    expect(verifyPayGlocalDigest(raw, hex, secret)).toBe(true);
    expect(verifyPayGlocalDigest(raw, b64, secret)).toBe(true);
    expect(verifyPayGlocalDigest(raw + ' ', hex, secret)).toBe(false);

    expect(mapPayGlocalStatus('SENT_FOR_CAPTURE')).toBe('paid');
    expect(mapPayGlocalStatus('SUCCESS')).toBe('paid');
    expect(mapPayGlocalStatus('DECLINED')).toBe('failed');
    expect(mapPayGlocalStatus('CANCELLED')).toBe('cancelled');
    expect(mapPayGlocalStatus('INPROGRESS')).toBe('pending');
  });

  it('validates UPI VPA, builds upi://pay deep link, and blocks SVG/HTML masquerading as images', () => {
    expect(UpiVpaSchema.safeParse('bizvoxa@okhdfcbank').success).toBe(true);
    expect(UpiVpaSchema.safeParse('not-a-vpa').success).toBe(false);

    const uri = buildUpiDeepLink({ vpa: 'bizvoxa@upi', payeeName: 'BizVoxa', amountMajor: 999, note: 'Plan' });
    expect(uri).toContain('upi://pay?');
    expect(uri).toContain('pa=bizvoxa%40upi');
    expect(uri).toContain('am=999.00');

    const pngMagic = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const svgFake = new TextEncoder().encode('<svg onload=alert(1)></svg>');
    expect(detectSafeImageFormat(pngMagic)).toBe('png');
    expect(detectSafeImageFormat(svgFake)).toBeNull();
  });
});
