/**
 * Cashfree Tenant-Owned Payment Adapter (PRD-P8 §P8.2).
 * Uses Cashfree Payment Links API with sandbox/live host isolation and
 * timing-safe timestamped base64 HMAC webhook verification.
 */

import {
  parseProviderHttpError,
  verifyCashfreeSignature,
  type PaymentProviderAdapter,
} from './adapter';

export interface CashfreeCredentials {
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  environment: 'sandbox' | 'live';
}

export class CashfreeAdapter implements PaymentProviderAdapter {
  readonly provider = 'cashfree' as const;
  readonly capabilities = {
    paymentLinks: true,
    dynamicQr: true,
    partialPayments: true,
    refunds: true,
    cancelLink: true,
  } as const;

  private readonly apiVersion = '2023-08-01';

  constructor(
    private readonly creds: CashfreeCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private get baseUrl(): string {
    return this.creds.environment === 'live'
      ? 'https://api.cashfree.com/pg'
      : 'https://sandbox.cashfree.com/pg';
  }

  private headers(): Record<string, string> {
    return {
      'x-client-id': this.creds.clientId,
      'x-client-secret': this.creds.clientSecret,
      'x-api-version': this.apiVersion,
      'content-type': 'application/json',
    };
  }

  verifyWebhookSignature(
    rawBody: string,
    signature: string,
    webhookSecret: string,
    timestamp = ''
  ): boolean {
    return verifyCashfreeSignature(rawBody, timestamp, signature, webhookSecret);
  }

  async createPaymentLink(input: {
    linkId: string;
    amountMinor: number;
    currency: string;
    purpose: string;
    customerName: string;
    customerPhone: string;
    customerEmail?: string;
    expiryIso?: string;
    returnUrl?: string;
  }): Promise<{ providerLinkId: string; shortUrl: string; status: string; linkQrCode?: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/links`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        link_id: input.linkId,
        link_amount: Number((input.amountMinor / 100).toFixed(2)),
        link_currency: input.currency.toUpperCase(),
        link_purpose: input.purpose,
        customer_details: {
          customer_name: input.customerName,
          customer_phone: input.customerPhone,
          ...(input.customerEmail ? { customer_email: input.customerEmail } : {}),
        },
        ...(input.expiryIso ? { link_expiry_time: input.expiryIso } : {}),
        ...(input.returnUrl ? { link_meta: { return_url: input.returnUrl } } : {}),
      }),
    });
    if (!res.ok) throw await parseProviderHttpError(res, 'cashfree', 'Cashfree', 'createPaymentLink');
    const data = (await res.json()) as {
      link_id: string;
      link_url: string;
      link_status: string;
      link_qrcode?: string;
    };
    return {
      providerLinkId: data.link_id,
      shortUrl: data.link_url,
      status: data.link_status,
      linkQrCode: data.link_qrcode,
    };
  }

  async fetchPaymentLinkStatus(linkId: string): Promise<{
    status: string;
    amountMinor: number;
    currency: string;
    referenceId: string;
  }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/links/${encodeURIComponent(linkId)}`,
      { headers: this.headers() }
    );
    if (!res.ok) throw await parseProviderHttpError(res, 'cashfree', 'Cashfree', 'fetchPaymentLinkStatus');
    const data = (await res.json()) as {
      link_id: string;
      link_status: string;
      link_amount: number;
      link_currency: string;
    };
    return {
      status: data.link_status,
      amountMinor: Math.round(data.link_amount * 100),
      currency: data.link_currency,
      referenceId: data.link_id,
    };
  }

  async cancelPaymentLink(linkId: string): Promise<{ status: string }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/links/${encodeURIComponent(linkId)}/cancel`,
      { method: 'POST', headers: this.headers() }
    );
    if (!res.ok) throw await parseProviderHttpError(res, 'cashfree', 'Cashfree', 'cancelPaymentLink');
    const data = (await res.json().catch(() => ({}))) as { link_status?: string };
    return { status: data.link_status ?? 'CANCELLED' };
  }
}
