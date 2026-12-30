import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

function encryptMetaRequest(payload: Record<string, unknown>) {
  const aesKey = crypto.randomBytes(16);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-gcm', aesKey, iv);
  const encryptedData = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const encryptedKey = crypto.publicEncrypt(
    {
      key: publicKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    aesKey
  );
  return {
    aesKey,
    iv,
    envelope: {
      encrypted_flow_data: encryptedData.toString('base64'),
      encrypted_aes_key: encryptedKey.toString('base64'),
      initial_vector: iv.toString('base64'),
    },
  };
}

function decryptMetaResponse(base64Body: string, aesKey: Buffer, requestIv: Buffer) {
  const flippedIv = Buffer.from(requestIv.map((b) => b ^ 0xff));
  const raw = Buffer.from(base64Body, 'base64');
  const decipher = crypto.createDecipheriv('aes-128-gcm', aesKey, flippedIv);
  decipher.setAuthTag(raw.subarray(-16));
  const plaintext = Buffer.concat([
    decipher.update(raw.subarray(0, -16)),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(plaintext) as Record<string, unknown>;
}

describe('POST /api/whatsapp/flows/data-exchange', () => {
  const originalKey = process.env.META_FLOWS_PRIVATE_KEY_PEM;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.META_FLOWS_PRIVATE_KEY_PEM;
    else process.env.META_FLOWS_PRIVATE_KEY_PEM = originalKey;
  });

  it('returns 503 when META_FLOWS_PRIVATE_KEY_PEM is not configured', async () => {
    delete process.env.META_FLOWS_PRIVATE_KEY_PEM;
    const res = await POST(
      new NextRequest('https://app.test/api/whatsapp/flows/data-exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(503);
  });

  it('decrypts a Meta ping request and responds with flipped-IV encrypted active status', async () => {
    process.env.META_FLOWS_PRIVATE_KEY_PEM = privateKey;
    const { aesKey, iv, envelope } = encryptMetaRequest({ action: 'ping', version: '3.0' });

    const res = await POST(
      new NextRequest('https://app.test/api/whatsapp/flows/data-exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(envelope),
      })
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const body = await res.text();
    const decrypted = decryptMetaResponse(body, aesKey, iv);
    expect(decrypted).toEqual({ data: { status: 'active' } });
  });

  it('returns HTTP 421 on tampered ciphertext so Meta refreshes key state', async () => {
    process.env.META_FLOWS_PRIVATE_KEY_PEM = privateKey;
    const { envelope } = encryptMetaRequest({ action: 'ping', version: '3.0' });
    const tamperedBytes = Buffer.from(envelope.encrypted_flow_data, 'base64');
    tamperedBytes[0] ^= 0x01;

    const res = await POST(
      new NextRequest('https://app.test/api/whatsapp/flows/data-exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...envelope,
          encrypted_flow_data: tamperedBytes.toString('base64'),
        }),
      })
    );

    expect(res.status).toBe(421);
  });
});
