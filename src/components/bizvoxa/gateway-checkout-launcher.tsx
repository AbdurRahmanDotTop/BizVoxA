'use client';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, cb: (resp: unknown) => void) => void;
    };
  }
}

export interface LaunchCheckoutInput {
  checkoutMode: 'redirect' | 'razorpay_modal' | 'payu_form';
  checkoutUrl: string | null;
  gatewayPayloadMeta: Record<string, unknown> | null;
  onRazorpaySuccess?: (payload: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }) => Promise<void> | void;
  onCancelled?: (reason: string) => void;
  onError?: (message: string) => void;
}

function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') return resolve(false);
    if (window.Razorpay) return resolve(true);
    const existing = document.querySelector<HTMLScriptElement>('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)));
      existing.addEventListener('error', () => resolve(false));
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

/**
 * Shared real payment gateway checkout launcher used across:
 * - `/onboarding/activate` (activation payments)
 * - `/settings/billing` (plan upgrades)
 * - `/payments` (tenant customer payment links)
 *
 * SECURITY: Never marks anything paid on the client. Razorpay modal callbacks
 * strictly forward `{ orderId, paymentId, signature }` to the backend for HMAC
 * + server-side Status API verification.
 */
export async function launchGatewayCheckout(input: LaunchCheckoutInput): Promise<void> {
  const meta = input.gatewayPayloadMeta ?? {};

  if (input.checkoutMode === 'redirect') {
    if (!input.checkoutUrl || !/^https:\/\//i.test(input.checkoutUrl)) {
      input.onError?.('The payment gateway did not return a valid HTTPS checkout URL.');
      return;
    }
    window.location.assign(input.checkoutUrl);
    return;
  }

  if (input.checkoutMode === 'payu_form') {
    const actionUrl = typeof meta.actionUrl === 'string' ? meta.actionUrl : input.checkoutUrl;
    const fields = (meta.fields ?? null) as Record<string, string> | null;
    if (!actionUrl || !/^https:\/\//i.test(actionUrl) || !fields) {
      input.onError?.('PayU checkout form payload is incomplete.');
      return;
    }
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = actionUrl;
    form.style.display = 'none';
    for (const [k, v] of Object.entries(fields)) {
      const inp = document.createElement('input');
      inp.type = 'hidden';
      inp.name = k;
      inp.value = String(v);
      form.appendChild(inp);
    }
    document.body.appendChild(form);
    form.submit();
    return;
  }

  if (input.checkoutMode === 'razorpay_modal') {
    const ok = await loadRazorpayScript();
    if (!ok || !window.Razorpay) {
      input.onError?.('Could not load Razorpay Checkout (checkout.razorpay.com). Check your internet/ad-blocker and retry.');
      return;
    }
    const key = typeof meta.razorpayKeyId === 'string' ? meta.razorpayKeyId : '';
    const orderId = typeof meta.razorpayOrderId === 'string' ? meta.razorpayOrderId : '';
    if (!key || !orderId) {
      input.onError?.('Razorpay order metadata is missing. Please retry.');
      return;
    }
    const rzp = new window.Razorpay({
      key,
      order_id: orderId,
      amount: meta.amountMinor,
      currency: meta.currency,
      name: typeof meta.businessName === 'string' ? meta.businessName : 'BizVoxa',
      description: typeof meta.description === 'string' ? meta.description : 'BizVoxa Subscription Payment',
      prefill: {
        name: typeof meta.prefillName === 'string' ? meta.prefillName : '',
        email: typeof meta.prefillEmail === 'string' ? meta.prefillEmail : '',
        contact: typeof meta.prefillContact === 'string' ? meta.prefillContact : '',
      },
      theme: { color: '#006B5C' },
      handler: (response: {
        razorpay_order_id?: string;
        razorpay_payment_id?: string;
        razorpay_signature?: string;
      }) => {
        void input.onRazorpaySuccess?.({
          razorpayOrderId: response.razorpay_order_id ?? orderId,
          razorpayPaymentId: response.razorpay_payment_id ?? '',
          razorpaySignature: response.razorpay_signature ?? '',
        });
      },
      modal: {
        ondismiss: () => {
          input.onCancelled?.('Razorpay checkout was cancelled before completing payment. You can retry anytime.');
        },
      },
    });
    rzp.on('payment.failed', (resp: unknown) => {
      const errObj = (resp as { error?: { description?: string } })?.error;
      input.onError?.(errObj?.description ?? 'Payment was declined by the bank/gateway. Please retry.');
    });
    rzp.open();
    return;
  }

  input.onError?.('Unsupported checkout mode.');
}
