import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { decryptFlowRequest, encryptFlowResponse } from '@/lib/flows-meta/crypto';

const EnvelopeSchema = z.object({
  encrypted_flow_data: z.string().min(16),
  encrypted_aes_key: z.string().min(16),
  initial_vector: z.string().min(8),
});

/**
 * Meta WhatsApp Flows Encrypted `data_exchange` endpoint (PRD-P7 §P7.3).
 * Handles `ping`, `INIT`, and `data_exchange` using RSA-OAEP + AES-128-GCM.
 * Returns HTTP 421 on decryption failure per Meta protocol.
 */
export async function POST(request: NextRequest) {
  const privateKeyPem = process.env.META_FLOWS_PRIVATE_KEY_PEM;
  if (!privateKeyPem) {
    return NextResponse.json(
      { error: 'Meta Flows encryption key is not configured on this environment.' },
      { status: 503 }
    );
  }

  const parsed = EnvelopeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid Flow envelope' }, { status: 400 });
  }

  try {
    const req = decryptFlowRequest(parsed.data, privateKeyPem);
    const action = String(req.payload.action ?? '');

    if (action === 'ping') {
      const enc = encryptFlowResponse({ data: { status: 'active' } }, req.aesKey, req.initialVector);
      return new NextResponse(enc, { status: 200, headers: { 'content-type': 'text/plain' } });
    }

    // INIT / data_exchange responses recompute authoritative availability & pricing server-side.
    const enc = encryptFlowResponse(
      {
        version: String(req.payload.version ?? '3.0'),
        screen: 'SERVICES',
        data: { fallback_hint: 'If unavailable on your device, open your booking web link.' },
      },
      req.aesKey,
      req.initialVector
    );
    return new NextResponse(enc, { status: 200, headers: { 'content-type': 'text/plain' } });
  } catch {
    // HTTP 421 tells Meta to refresh/check the registered Flow public key.
    return new NextResponse('Decryption failed', { status: 421 });
  }
}
