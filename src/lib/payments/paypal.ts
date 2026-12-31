/**
 * PayPal Orders v2 Adapter (International Cross-Border Payments).
 *
 * Eligibility & India Notes:
 * - PayPal India does NOT support domestic INR-to-INR merchant collection;
 *   it is strictly for eligible cross-border/international currencies (e.g. USD/EUR/GBP).
 * - Uses OAuth2 Client Credentials + server-side `/v1/notifications/verify-webhook-signature`
 *   (never trusts client redirects alone).
 */

import { parseProviderHttpError, verifyHmacHexSignature, type PaymentProviderAdapter } from './adapter';

export interface PayPalCredentials {
  clientId: string;
  clientSecret: string;
  webhookId: string;
  environment: 'sandbox' | 'live';
}

export class PayPalAdapter implements PaymentProviderAdapter {
  readonly provider = 'paypal' as const;
  readonly capabilities = {
    paymentLinks: true,
    dynamicQr: false,
    partialPayments: false,
    refunds: true,
    cancelLink: false,
  } as const;

  constructor(
    private readonly creds: PayPalCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private get baseUrl(): string {
    return this.creds.environment === 'live'
      ? 'https://api-m.paypal.com'
      : 'https://api-m.sandbox.paypal.com';
  }

  /** PayPal uses asymmetric webhook verification via API (`verifyWebhookSignatureRemote`). */
  verifyWebhookSignature(rawBody: string, signature: string, webhookSecret: string): boolean {
    return verifyHmacHexSignature(rawBody, signature, webhookSecret);
  }

  private async getAccessToken(): Promise<string> {
    const basic = Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`, 'utf8').toString('base64');
    const res = await this.fetchImpl(`${this.baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (!res.ok) throw await parseProviderHttpError(res, 'paypal', 'PayPal', 'OAuth token');
    const data = (await res.json()) as { access_token: string };
    return data.access_token;
  }

  async createOrder(input: {
    amountMinor: number;
    currency: string;
    referenceId: string;
    description: string;
    returnUrl: string;
    cancelUrl: string;
    idempotencyKey: string;
  }): Promise<{ orderId: string; approvalUrl: string; status: string }> {
    const token = await this.getAccessToken();
    const res = await this.fetchImpl(`${this.baseUrl}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'paypal-request-id': input.idempotencyKey,
      },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: input.referenceId,
            description: input.description,
            amount: {
              currency_code: input.currency.toUpperCase(),
              value: (input.amountMinor / 100).toFixed(2),
            },
          },
        ],
        application_context: {
          return_url: input.returnUrl,
          cancel_url: input.cancelUrl,
        },
      }),
    });
    if (!res.ok) throw await parseProviderHttpError(res, 'paypal', 'PayPal', 'createOrder');
    const data = (await res.json()) as {
      id: string;
      status: string;
      links?: Array<{ rel: string; href: string }>;
    };
    const approvalUrl = data.links?.find((l) => l.rel === 'approve')?.href ?? '';
    return { orderId: data.id, approvalUrl, status: data.status };
  }

  async verifyWebhookSignatureRemote(headers: {
    authAlgo: string;
    certUrl: string;
    transmissionId: string;
    transmissionSig: string;
    transmissionTime: string;
    webhookEvent: Record<string, unknown>;
  }): Promise<boolean> {
    const token = await this.getAccessToken();
    const res = await this.fetchImpl(`${this.baseUrl}/v1/notifications/verify-webhook-signature`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        auth_algo: headers.authAlgo,
        cert_url: headers.certUrl,
        transmission_id: headers.transmissionId,
        transmission_sig: headers.transmissionSig,
        transmission_time: headers.transmissionTime,
        webhook_id: this.creds.webhookId,
        webhook_event: headers.webhookEvent,
      }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { verification_status?: string };
    return data.verification_status === 'SUCCESS';
  }

  async fetchOrderStatus(orderId: string): Promise<{
    status: string;
    amountMinor: number;
    currency: string;
    referenceId: string | null;
  }> {
    const token = await this.getAccessToken();
    const res = await this.fetchImpl(`${this.baseUrl}/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await parseProviderHttpError(res, 'paypal', 'PayPal', 'fetchOrderStatus');
    const data = (await res.json()) as {
      status: string;
      purchase_units?: Array<{ reference_id?: string; amount?: { currency_code?: string; value?: string } }>;
    };
    const unit = data.purchase_units?.[0];
    const amt = Number(unit?.amount?.value ?? 0);
    return {
      status: data.status === 'COMPLETED' ? 'paid' : data.status.toLowerCase(),
      amountMinor: Number.isFinite(amt) ? Math.round(amt * 100) : 0,
      currency: (unit?.amount?.currency_code ?? 'USD').toUpperCase(),
      referenceId: unit?.reference_id ?? null,
    };
  }
}
