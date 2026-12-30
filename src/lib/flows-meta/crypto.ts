/**
 * Meta WhatsApp Flows Encrypted `data_exchange` Helper (PRD-02 §6.10, PRD-P7).
 * Implements Meta's RSA-OAEP (SHA-256) + AES-128-GCM envelope decryption and
 * bitwise-flipped-IV response encryption + opaque tenant-bound `flow_token`.
 */

import crypto from 'node:crypto';

export interface FlowEncryptedEnvelope {
  encrypted_flow_data: string;
  encrypted_aes_key: string;
  initial_vector: string;
}

export interface DecryptedFlowRequest {
  payload: Record<string, unknown>;
  aesKey: Buffer;
  initialVector: Buffer;
}

export function decryptFlowRequest(
  envelope: FlowEncryptedEnvelope,
  privateKeyPem: string
): DecryptedFlowRequest {
  const encryptedAesKey = Buffer.from(envelope.encrypted_aes_key, 'base64');
  const aesKey = crypto.privateDecrypt(
    {
      key: privateKeyPem,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    encryptedAesKey
  );

  const initialVector = Buffer.from(envelope.initial_vector, 'base64');
  const flowDataBuf = Buffer.from(envelope.encrypted_flow_data, 'base64');
  const TAG_LEN = 16;
  const ciphertext = flowDataBuf.subarray(0, -TAG_LEN);
  const authTag = flowDataBuf.subarray(-TAG_LEN);

  const decipher = crypto.createDecipheriv('aes-128-gcm', aesKey, initialVector);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return {
    payload: JSON.parse(plaintext) as Record<string, unknown>,
    aesKey,
    initialVector,
  };
}

export function encryptFlowResponse(
  responseObj: Record<string, unknown>,
  aesKey: Buffer,
  initialVector: Buffer
): string {
  // Meta protocol requires bitwise-inverting every byte of the request IV.
  const flippedIv = Buffer.from(initialVector.map((b) => b ^ 0xff));
  const cipher = crypto.createCipheriv('aes-128-gcm', aesKey, flippedIv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(responseObj), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return ciphertext.toString('base64');
}

export function signFlowToken(
  data: { tenantId: string; contactId: string; flowId: string; expMs: number },
  secret: string
): string {
  const body = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyFlowToken(
  token: string,
  secret: string,
  nowMs = Date.now()
): { tenantId: string; contactId: string; flowId: string; expMs: number } | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      tenantId: string;
      contactId: string;
      flowId: string;
      expMs: number;
    };
    if (!parsed.expMs || parsed.expMs < nowMs) return null;
    return parsed;
  } catch {
    return null;
  }
}
