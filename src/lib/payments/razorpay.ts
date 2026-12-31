/**
 * Razorpay Tenant-Owned Payment Adapter (PRD-P8 §P8.2).
 * Supports Payment Links API, Dynamic QR Codes API, fetchPaymentStatus,
 * refund initiation, and timing-safe X-Razorpay-Signature verification.
 */

import {
  verifyHmacHexSignature,
  type PaymentProviderAdapter,
} from './adapter';

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}

export class RazorpayAdapter implements PaymentProviderAdapter {
  readonly provider = 'razorpay' as const;
  readonly capabilities = {
    paymentLinks: true,
    dynamicQr: true,
    partialPayments: true,
    refunds: true,
    cancelLink: true,
  } as const;

  private readonly baseUrl = 'https://api.razorpay.com/v1';

  constructor(
    private readonly creds: RazorpayCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private authHeader(): string {
    return `Basic ${Buffer.from(`${this.creds.keyId}:${this.creds.keySecret}`, 'utf8').toString('base64')}`;
  }

  verifyWebhookSignature(rawBody: string, signature: string, webhookSecret: string): boolean {
    return verifyHmacHexSignature(rawBody, signature, webhookSecret);
  }

  /** Verifies Razorpay Checkout.js callback signature: HMAC-SHA256(orderId + '|' + paymentId, keySecret). */
  verifyCheckoutSignature(orderId: string, paymentId: string, receivedSignature: string): boolean {
    return verifyHmacHexSignature(`${orderId}|${paymentId}`, receivedSignature, this.creds.keySecret);
  }

  /** Creates an official Razorpay Order for Checkout.js modal integration. */
  async createOrder(input: {
    amountMinor: number;
    currency: string;
    receipt: string;
    notes?: Record<string, string>;
  }): Promise<{ orderId: string; amountMinor: number; currency: string; status: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/orders`, {
      method: 'POST',
      headers: {
        authorization: this.authHeader(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        amount: input.amountMinor,
        currency: input.currency.toUpperCase(),
        receipt: input.receipt.slice(0, 40),
        ...(input.notes ? { notes: input.notes } : {}),
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let desc = '';
      try {
        const j = JSON.parse(errText) as { error?: { description?: string; code?: string } };
        desc = j.error?.description ?? j.error?.code ?? '';
      } catch { /* ignore */ }
      throw new Error(`Razorpay createOrder failed with HTTP ${res.status}${desc ? `: ${desc}` : ''}`);
    }
    const data = (await res.json()) as { id: string; amount: number; currency: string; status: string };
    return {
      orderId: data.id,
      amountMinor: data.amount,
      currency: data.currency,
      status: data.status,
    };
  }

  async fetchOrderPayments(orderId: string): Promise<Array<{ id: string; status: string; amountMinor: number; currency: string }>> {
    const res = await this.fetchImpl(`${this.baseUrl}/orders/${encodeURIComponent(orderId)}/payments`, {
      headers: { authorization: this.authHeader() },
    });
    if (!res.ok) throw new Error(`Razorpay fetchOrderPayments failed with HTTP ${res.status}`);
    const data = (await res.json()) as {
      items?: Array<{ id: string; status: string; amount: number; currency: string }>;
    };
    return (data.items ?? []).map((i) => ({
      id: i.id,
      status: i.status,
      amountMinor: i.amount,
      currency: i.currency,
    }));
  }

  async createPaymentLink(input: {
    amountMinor: number;
    currency: string;
    referenceId: string;
    description: string;
    customerName: string;
    customerPhoneE164?: string;
    customerEmail?: string;
    expireByUnixSec?: number;
    callbackUrl?: string;
  }): Promise<{ providerLinkId: string; shortUrl: string; status: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/payment_links`, {
      method: 'POST',
      headers: {
        authorization: this.authHeader(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        amount: input.amountMinor,
        currency: input.currency.toUpperCase(),
        reference_id: input.referenceId,
        description: input.description,
        customer: {
          name: input.customerName,
          ...(input.customerPhoneE164 ? { contact: input.customerPhoneE164 } : {}),
          ...(input.customerEmail ? { email: input.customerEmail } : {}),
        },
        ...(input.expireByUnixSec ? { expire_by: input.expireByUnixSec } : {}),
        ...(input.callbackUrl ? { callback_url: input.callbackUrl, callback_method: 'get' } : {}),
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let desc = '';
      try {
        const j = JSON.parse(errText) as { error?: { description?: string } };
        desc = j.error?.description ?? '';
      } catch { /* ignore */ }
      throw new Error(`Razorpay createPaymentLink failed with HTTP ${res.status}${desc ? `: ${desc}` : ''}`);
    }
    const data = (await res.json()) as { id: string; short_url: string; status: string };
    return { providerLinkId: data.id, shortUrl: data.short_url, status: data.status };
  }

  async createDynamicQr(input: {
    amountMinor: number;
    referenceId: string;
    description: string;
    closeByUnixSec: number;
  }): Promise<{ providerQrId: string; imageUrl: string; status: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/payments/qr_codes`, {
      method: 'POST',
      headers: {
        authorization: this.authHeader(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        type: 'upi_qr',
        usage: 'single_use',
        fixed_amount: true,
        payment_amount: input.amountMinor,
        description: input.description,
        close_by: input.closeByUnixSec,
        notes: { reference_id: input.referenceId },
      }),
    });
    if (!res.ok) throw new Error(`Razorpay createDynamicQr failed with HTTP ${res.status}`);
    const data = (await res.json()) as { id: string; image_url: string; status: string };
    return { providerQrId: data.id, imageUrl: data.image_url, status: data.status };
  }

  async fetchPaymentStatus(providerPaymentId: string): Promise<{
    status: string;
    amountMinor: number;
    currency: string;
    referenceId: string | null;
  }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/payments/${encodeURIComponent(providerPaymentId)}`,
      { headers: { authorization: this.authHeader() } }
    );
    if (!res.ok) throw new Error(`Razorpay fetchPaymentStatus failed with HTTP ${res.status}`);
    const data = (await res.json()) as {
      status: string;
      amount: number;
      currency: string;
      notes?: { reference_id?: string };
    };
    return {
      status: data.status,
      amountMinor: data.amount,
      currency: data.currency,
      referenceId: data.notes?.reference_id ?? null,
    };
  }

  async refundPayment(input: {
    providerPaymentId: string;
    amountMinor: number;
    idempotencyNote: string;
  }): Promise<{ providerRefundId: string; status: string }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/payments/${encodeURIComponent(input.providerPaymentId)}/refund`,
      {
        method: 'POST',
        headers: {
          authorization: this.authHeader(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          amount: input.amountMinor,
          notes: { idempotency_note: input.idempotencyNote },
        }),
      }
    );
    if (!res.ok) throw new Error(`Razorpay refundPayment failed with HTTP ${res.status}`);
    const data = (await res.json()) as { id: string; status: string };
    return { providerRefundId: data.id, status: data.status };
  }
}
