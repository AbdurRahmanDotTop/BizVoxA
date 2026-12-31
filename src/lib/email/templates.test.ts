import { describe, expect, it } from 'vitest';
import {
  ALL_LIFECYCLE_EVENTS,
  getSupabaseAuthEmailTemplates,
  renderLifecycleEmail,
  sendLifecycleEmail,
} from './templates';
import { escapeEmailHtml, sanitizeEmailActionUrl } from './adapter';

describe('BizVoxa branded email templates', () => {
  it('renders all 15 lifecycle templates with BizVoxa branding and zero Supabase text', () => {
    for (const event of ALL_LIFECYCLE_EVENTS) {
      const tpl = renderLifecycleEmail(
        event,
        {
          recipientName: 'Aarav',
          companyName: 'Acme Clinic',
          planName: 'Growth',
          previousPlanName: 'Starter',
          billingInterval: 'monthly',
          amountLabel: '₹2,499',
          referenceId: 'UTR1234567890',
          paymentMethod: 'UPI / QR',
          rejectionReason: 'Amount mismatch',
          expiryDate: '31 Jan 2027',
          actionUrl: 'https://app.bizvoxa.top/onboarding/activate',
        },
        'https://app.bizvoxa.top'
      );

      expect(tpl.subject).toContain('BizVoxa');
      expect(tpl.subject).not.toMatch(/^Notification$/i);
      expect(tpl.html).toContain('BizVoxa');
      expect(tpl.html).toContain('Support@BizVoxa.Top');
      expect(tpl.html).toContain('421605');
      expect(tpl.html.toLowerCase()).not.toContain('powered by supabase');
      expect(tpl.html.toLowerCase()).not.toContain('supabase auth');
      expect(tpl.html).not.toContain('{{');
      expect(tpl.html).not.toContain('undefined');
      expect(tpl.text).not.toContain('{{');
      expect(tpl.text.length).toBeGreaterThan(20);
    }
  });

  it('uses exact requested dynamic subjects for key lifecycle events', () => {
    expect(renderLifecycleEmail('email_verification').subject).toBe('Verify Your Email Address – BizVoxa');
    expect(renderLifecycleEmail('account_activated').subject).toBe('Your BizVoxa Account Has Been Activated');
    expect(renderLifecycleEmail('payment_received').subject).toBe('Payment Received – BizVoxa Subscription');
    expect(renderLifecycleEmail('payment_pending_review').subject).toBe('Payment Verification Pending – BizVoxa');
    expect(renderLifecycleEmail('payment_approved').subject).toBe('Your Payment Has Been Approved – BizVoxa');
    expect(renderLifecycleEmail('plan_upgraded').subject).toBe('Your Subscription Plan Has Been Upgraded – BizVoxa');
    expect(renderLifecycleEmail('password_reset').subject).toBe('Reset Your BizVoxa Account Password');
  });

  it('escapes HTML injection inside dynamic fields and blocks javascript: URLs', () => {
    const rendered = renderLifecycleEmail('payment_rejected', {
      companyName: '<script>alert(1)</script>',
      rejectionReason: '<img src=x onerror=alert(1)>',
      actionUrl: 'javascript:alert(1)',
    });
    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain('&lt;script&gt;');
    expect(rendered.html).not.toContain('javascript:alert(1)');
    expect(escapeEmailHtml('a&b"c')).toBe('a&amp;b&quot;c');
    expect(sanitizeEmailActionUrl('javascript:void(0)')).toBeNull();
    expect(sanitizeEmailActionUrl('{{ .ConfirmationURL }}')).toBe('{{ .ConfirmationURL }}');
  });

  it('exports 5 copy-ready Supabase Auth Go templates with BizVoxa branding', () => {
    const authTpls = getSupabaseAuthEmailTemplates('https://app.bizvoxa.top');
    expect(authTpls).toHaveLength(5);
    for (const t of authTpls) {
      expect(t.subject).toContain('BizVoxa');
      expect(t.html).toContain('{{ .ConfirmationURL }}');
      expect(t.html.toLowerCase()).not.toContain('powered by supabase');
    }
  });

  it('runs sendLifecycleEmail safely in dry-run when BREVO_API_KEY is unset', async () => {
    const prev = process.env.BREVO_API_KEY;
    delete process.env.BREVO_API_KEY;
    try {
      const res = await sendLifecycleEmail('account_activated', { email: 'owner@example.com', name: 'Owner' }, { planName: 'Starter' });
      expect(res.dryRun).toBe(true);
      expect(res.subject).toBe('Your BizVoxa Account Has Been Activated');
    } finally {
      if (prev) process.env.BREVO_API_KEY = prev;
    }
  });
});
