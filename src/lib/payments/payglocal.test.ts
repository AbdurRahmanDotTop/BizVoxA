import crypto from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PayGlocalAdapter,
  buildPayGlocalJwe,
  buildPayGlocalJws,
  inspectPublicKeyOrCert,
  mapPayGlocalStatus,
  parsePayGlocalFilename,
  verifyPayGlocalDigest,
  verifyPayGlocalWebhook,
  verifyPayGlocalWebhookJws,
} from './payglocal';
import { parsePayGlocalCreds } from './checkout-engine';

let merchantPrivatePem = '';
let merchantPublicPem = '';
let pgPrivatePem = '';
let pgPublicPem = '';

beforeAll(() => {
  const m = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  merchantPrivatePem = m.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  merchantPublicPem = m.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const p = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  pgPrivatePem = p.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  pgPublicPem = p.publicKey.export({ type: 'spki', format: 'pem' }).toString();
});

describe('PayGlocal official GCC crypto & validation', () => {
  it('parses downloaded GCC filenames for merchant private keys & PayGlocal certificates', () => {
    expect(parsePayGlocalFilename('kId-cTwVPjp5l2c3xHo3_ptplabdurrah9915.pem')).toEqual({
      kind: 'merchant_private',
      keyId: 'kId-cTwVPjp5l2c3xHo3',
      merchantId: 'ptplabdurrah9915',
    });
    expect(parsePayGlocalFilename('pubKid123_glocal.cert')).toEqual({
      kind: 'payglocal_cert',
      publicKeyId: 'pubKid123',
    });
    expect(parsePayGlocalFilename('random.txt')).toEqual({ kind: 'unknown' });
  });

  it('rejects private keys pasted into public key field and validates valid RSA public keys', () => {
    const bad = inspectPublicKeyOrCert(merchantPrivatePem);
    expect(bad.valid).toBe(false);
    expect(bad.error).toMatch(/private key/i);

    const good = inspectPublicKeyOrCert(pgPublicPem);
    expect(good.valid).toBe(true);
    expect(good.kind).toBe('public_key');
    expect(good.algorithm).toBe('rsa');
  });

  it('encrypts PayCollect payload into decryptable RFC 7516 JWE (RSA-OAEP-256 + A128CBC-HS256)', () => {
    const raw = JSON.stringify({ merchantTxnId: 'BVX123', paymentData: { totalAmount: '999.00', txnCurrency: 'INR' } });
    const jwe = buildPayGlocalJwe({
      payloadJson: raw,
      payglocalPublicKeyPem: pgPublicPem,
      publicKeyId: 'pub-kid-1',
    });
    const parts = jwe.split('.');
    expect(parts).toHaveLength(5);

    const [hdrB64, encKeyB64, ivB64, ctB64, tagB64] = parts;
    const hdr = JSON.parse(Buffer.from(hdrB64, 'base64url').toString('utf8')) as Record<string, unknown>;
    expect(hdr.alg).toBe('RSA-OAEP-256');
    expect(hdr.enc).toBe('A128CBC-HS256');
    expect(hdr.kid).toBe('pub-kid-1');

    const cek = crypto.privateDecrypt(
      { key: pgPrivatePem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(encKeyB64, 'base64url')
    );
    const macKey = cek.subarray(0, 16);
    const encKey = cek.subarray(16, 32);
    const iv = Buffer.from(ivB64, 'base64url');
    const ct = Buffer.from(ctB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');

    const aad = Buffer.from(hdrB64, 'ascii');
    const al = Buffer.alloc(8);
    al.writeBigUInt64BE(BigInt(aad.length * 8));
    const expectedTag = crypto.createHmac('sha256', macKey).update(Buffer.concat([aad, iv, ct, al])).digest().subarray(0, 16);
    expect(Buffer.compare(tag, expectedTag)).toBe(0);

    const decipher = crypto.createDecipheriv('aes-128-cbc', encKey, iv);
    const plaintext = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    expect(plaintext).toBe(raw);
  });

  it('sends JWE request body with x-gl-enc: true header when encryptionMode is jwe_and_jws', async () => {
    let seenBody = '';
    let seenHeaders: HeadersInit | undefined;
    const mockFetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      seenBody = String(init?.body ?? '');
      seenHeaders = init?.headers;
      return new Response(
        JSON.stringify({ gid: 'gl-jwe-1', status: 'CREATED', data: { redirectUrl: 'https://pay.uat.payglocal.in/r' } }),
        { status: 200 }
      );
    });

    const adapter = new PayGlocalAdapter(
      {
        merchantId: 'ptplabdurrah9915',
        keyId: 'kId-cTwVPjp5l2c3xHo3',
        privateKeyPem: merchantPrivatePem,
        encryptionMode: 'jwe_and_jws',
        publicKeyId: 'pub-kid-1',
        payglocalPublicKeyPem: pgPublicPem,
        defaultCountry: 'IND',
        environment: 'sandbox',
      },
      mockFetch as unknown as typeof fetch
    );
    const out = await adapter.initiatePayCollect({
      merchantTxnId: 'BVX-JWE-001',
      amountMinor: 19900,
      currency: 'USD',
      callbackUrl: 'https://bizvoxa.top/payments/result/abc',
      customerEmail: 'buyer@example.com',
      customerName: 'Ayesha Khan',
    });
    expect(out.gid).toBe('gl-jwe-1');
    expect(seenBody.split('.')).toHaveLength(5);

    const jwsToken = (seenHeaders as Record<string, string>)['x-gl-token-external'];
    const jwsHdr = JSON.parse(Buffer.from(jwsToken.split('.')[0], 'base64url').toString('utf8')) as Record<string, unknown>;
    expect(jwsHdr['x-gl-enc']).toBe('true');
    expect(jwsHdr.kid).toBe('kId-cTwVPjp5l2c3xHo3');
    expect(jwsHdr.iss).toBe('ptplabdurrah9915');
  });

  it('verifies WEBHOOK_RSA_JWS & HMAC x-gl-digest webhooks and rejects tampered bodies', () => {
    const rawBody = JSON.stringify({ gid: 'gl-1', status: 'SENT_FOR_CAPTURE', merchantTxnId: 'BVX1' });
    const jws = buildPayGlocalJws({
      merchantId: 'payglocal',
      keyId: 'wh-kid-1',
      privateKeyPem: merchantPrivatePem,
      payloadJson: rawBody,
    });

    expect(verifyPayGlocalWebhookJws({ jwsToken: jws, rawBody, webhookPublicKeyPem: merchantPublicPem }).valid).toBe(true);
    expect(
      verifyPayGlocalWebhookJws({
        jwsToken: jws,
        rawBody: rawBody.replace('SENT_FOR_CAPTURE', 'FAILED'),
        webhookPublicKeyPem: merchantPublicPem,
      }).valid
    ).toBe(false);
    expect(
      verifyPayGlocalWebhook({
        rawBody,
        jwsToken: jws,
        webhookMode: 'jws',
        webhookPublicKeyPem: merchantPublicPem,
      })
    ).toEqual({ valid: true, method: 'jws', reason: undefined });

    const hmac = crypto.createHmac('sha256', 'my_secret').update(rawBody).digest('base64');
    expect(verifyPayGlocalDigest(rawBody, hmac, 'my_secret')).toBe(true);
    expect(verifyPayGlocalWebhook({ rawBody, hmacDigest: hmac, webhookMode: 'hmac', webhookSecret: 'my_secret' }).valid).toBe(true);
    expect(verifyPayGlocalWebhook({ rawBody, hmacDigest: 'bad', webhookMode: 'hmac', webhookSecret: 'my_secret' }).valid).toBe(false);
  });

  it('flags MID === KID, public-key-in-private-key, missing JWE cert, and expired webhook JWS dates', () => {
    const sameMidKid = parsePayGlocalCreds({
      rawKeyId: 'ptplabdurrah9915::ptplabdurrah9915',
      rawSecret: merchantPrivatePem,
      webhookSecret: '',
      publicConfig: { merchantId: 'ptplabdurrah9915', keyId: 'ptplabdurrah9915' },
      environment: 'live',
    });
    expect(sameMidKid.issues.join(' ')).toMatch(/identical to Merchant ID/i);

    const wrongKeyType = parsePayGlocalCreds({
      rawKeyId: 'mid1::kId-abc',
      rawSecret: merchantPublicPem,
      webhookSecret: '',
      publicConfig: { merchantId: 'mid1', keyId: 'kId-abc' },
      environment: 'sandbox',
    });
    expect(wrongKeyType.issues.join(' ')).toMatch(/public key or certificate/i);

    const jweMissingCert = parsePayGlocalCreds({
      rawKeyId: 'mid1::kId-abc',
      rawSecret: merchantPrivatePem,
      webhookSecret: '',
      publicConfig: {
        merchantId: 'mid1',
        keyId: 'kId-abc',
        encryptionMode: 'jwe_and_jws',
        webhookMode: 'jws',
        webhookPublicKeyPem: pgPublicPem,
        webhookKeyExpiresAt: '2026-03-30',
      },
      environment: 'live',
    });
    expect(jweMissingCert.issues.join(' ')).toMatch(/PayGlocal Public Certificate/i);
    expect(jweMissingCert.warnings.join(' ')).toMatch(/expired on 2026-03-30/i);
  });

  it('maps all official PayGlocal transaction statuses accurately', () => {
    expect(mapPayGlocalStatus('SENT_FOR_CAPTURE')).toBe('paid');
    expect(mapPayGlocalStatus('AUTHORIZED')).toBe('authorized');
    expect(mapPayGlocalStatus('ISSUER_DECLINE')).toBe('failed');
    expect(mapPayGlocalStatus('ABANDONED')).toBe('failed');
    expect(mapPayGlocalStatus('CUSTOMER_CANCELLED')).toBe('cancelled');
    expect(mapPayGlocalStatus('EXPIRED')).toBe('expired');
    expect(mapPayGlocalStatus('INPROGRESS')).toBe('pending');
  });
});
