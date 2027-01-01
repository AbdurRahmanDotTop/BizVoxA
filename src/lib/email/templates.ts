/**
 * BizVoxa Branded Transactional Email Templates & Lifecycle Dispatcher.
 *
 * Covers ALL platform events with event-specific dynamic subjects, responsive
 * inline-CSS BizVoxa branding, plain-text fallbacks, and strict HTML escaping.
 * Also exports Supabase Auth Go-template HTML/subjects (`{{ .ConfirmationURL }}`)
 * so Auth emails never expose default Supabase branding once applied + Custom SMTP enabled.
 */

import {
  BrevoEmailAdapter,
  DEFAULT_EMAIL_FROM,
  escapeEmailHtml,
  renderBizVoxaEmailHtml,
  type SendEmailResult,
} from './adapter';
import { resolveSiteOrigin } from '@/lib/config/site-url';
import { createServiceClient } from '@/lib/supabase/service';

export type LifecycleEmailEvent =
  | 'email_verification'
  | 'account_activated'
  | 'payment_received'
  | 'payment_pending_review'
  | 'payment_approved'
  | 'payment_rejected'
  | 'subscription_activated'
  | 'subscription_renewed'
  | 'subscription_expired'
  | 'subscription_cancelled'
  | 'plan_upgraded'
  | 'plan_downgraded'
  | 'password_reset'
  | 'password_changed'
  | 'admin_manual_payment_alert';

export interface EmailTemplateVars {
  recipientName?: string;
  companyName?: string;
  planName?: string;
  previousPlanName?: string;
  billingInterval?: string;
  amountLabel?: string;
  currency?: string;
  referenceId?: string;
  paymentMethod?: string;
  rejectionReason?: string;
  expiryDate?: string;
  actionUrl?: string;
  supportEmail?: string;
  userEmail?: string;
}

export interface RenderedEmailTemplate {
  event: LifecycleEmailEvent;
  label: string;
  subject: string;
  html: string;
  text: string;
  category: 'auth' | 'billing' | 'subscription' | 'admin';
}

export interface SupabaseAuthTemplateSpec {
  id: 'confirmation' | 'recovery' | 'invite' | 'magic_link' | 'email_change';
  supabaseSettingName: string;
  subject: string;
  html: string;
}

export interface EmailTemplateOverride {
  event_key: string;
  label?: string;
  subject_template: string;
  heading_template: string;
  body_html_template: string;
  text_template?: string | null;
  cta_label?: string | null;
  badge_text?: string | null;
  badge_tone?: 'teal' | 'amber' | 'red' | 'blue' | null;
  secondary_note?: string | null;
  is_active: boolean;
}

export const EMAIL_TEMPLATE_PLACEHOLDERS = [
  'recipientName',
  'companyName',
  'planName',
  'previousPlanName',
  'billingInterval',
  'amountLabel',
  'currency',
  'referenceId',
  'paymentMethod',
  'rejectionReason',
  'expiryDate',
  'userEmail',
  'supportEmail',
] as const;

export function applyTemplatePlaceholders(
  raw: string,
  vars: EmailTemplateVars,
  options?: { escapeHtml?: boolean }
): string {
  const map: Record<string, string> = {
    recipientName: vars.recipientName?.trim() || 'there',
    companyName: vars.companyName?.trim() || 'your BizVoxa workspace',
    planName: vars.planName?.trim() || 'your selected plan',
    previousPlanName: vars.previousPlanName?.trim() || 'your previous plan',
    billingInterval: vars.billingInterval?.trim() || 'monthly',
    amountLabel: vars.amountLabel?.trim() || '',
    currency: vars.currency?.trim() || 'INR',
    referenceId: vars.referenceId?.trim() || 'N/A',
    paymentMethod: vars.paymentMethod?.trim() || '',
    rejectionReason: vars.rejectionReason?.trim() || 'Could not be matched',
    expiryDate: vars.expiryDate?.trim() || '',
    userEmail: vars.userEmail?.trim() || '',
    supportEmail: vars.supportEmail?.trim() || DEFAULT_EMAIL_FROM.email,
  };
  return raw.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const val = map[key] ?? '';
    return options?.escapeHtml ? escapeEmailHtml(val) : val;
  });
}

function getSiteOrigin(): string {
  return resolveSiteOrigin();
}

function getBrandLogoUrl(siteOrigin: string): string | undefined {
  // Email clients often block localhost images and SVG data — use remote HTTPS PNG if configured, else crisp inline BizVoxa emblem
  if (process.env.EMAIL_BRAND_LOGO_URL && /^https:\/\//i.test(process.env.EMAIL_BRAND_LOGO_URL)) {
    return process.env.EMAIL_BRAND_LOGO_URL;
  }
  if (siteOrigin.startsWith('https://')) {
    return `${siteOrigin}/brand/bizvoxa-logo.svg`;
  }
  return undefined;
}

function detailRows(rows: Array<[string, string | undefined]>): string {
  const valid = rows.filter(([, v]) => Boolean(v && v.trim().length > 0));
  if (valid.length === 0) return '';
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:18px 0 6px 0;background:#F7F9FC;border:1px solid #E4E9F0;border-radius:10px;">
    ${valid
      .map(
        ([k, v], i) => `<tr>
          <td style="padding:10px 14px;font-size:13px;color:#667085;${i > 0 ? 'border-top:1px solid #E4E9F0;' : ''}width:42%;">${escapeEmailHtml(k)}</td>
          <td style="padding:10px 14px;font-size:13px;font-weight:700;color:#101828;${i > 0 ? 'border-top:1px solid #E4E9F0;' : ''}text-align:right;">${escapeEmailHtml(v ?? '')}</td>
        </tr>`
      )
      .join('')}
  </table>`;
}

export function renderLifecycleEmail(
  event: LifecycleEmailEvent,
  vars: EmailTemplateVars = {},
  siteOriginOverride?: string
): RenderedEmailTemplate {
  const origin = (siteOriginOverride ?? getSiteOrigin()).replace(/\/+$/, '');
  const logoUrl = getBrandLogoUrl(origin);
  const name = escapeEmailHtml(vars.recipientName?.trim() || 'there');
  const company = escapeEmailHtml(vars.companyName?.trim() || 'your BizVoxa workspace');
  const plan = escapeEmailHtml(vars.planName?.trim() || 'your selected plan');
  const prevPlan = escapeEmailHtml(vars.previousPlanName?.trim() || 'your previous plan');
  const supportEmail = vars.supportEmail?.trim() || DEFAULT_EMAIL_FROM.email;

  const dashboardUrl = vars.actionUrl || `${origin}/dashboard`;
  const activateUrl = vars.actionUrl || `${origin}/onboarding/activate`;
  const billingUrl = vars.actionUrl || `${origin}/settings/billing`;
  const adminUrl = vars.actionUrl || `${origin}/admin`;

  switch (event) {
    case 'email_verification': {
      const subject = 'Verify Your Email Address – BizVoxa';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        preheader: `Confirm your email address to continue activating ${vars.companyName || 'your BizVoxa account'}.`,
        badgeText: 'Action Required',
        badgeTone: 'blue',
        heading: 'Verify your email address',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">Thank you for registering <strong>${company}</strong> on BizVoxa. Please confirm your email address so we can continue your workspace activation.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Selected Plan', vars.planName],
            ['Billing Cycle', vars.billingInterval],
          ])}`,
        ctaLabel: 'Verify Email Address',
        ctaUrl: activateUrl,
        secondaryNote:
          'Security reminder: Your dashboard unlocks only after <strong>both</strong> email verification and verified payment confirmation are complete. If you did not create this account, you can safely ignore this message.',
      });
      const text = `Hello ${vars.recipientName || 'there'},\n\nPlease verify your email address for ${vars.companyName || 'BizVoxa'}:\n${activateUrl}\n\nDashboard access unlocks after both email verification and verified payment confirmation.`;
      return { event, label: 'Email Verification', subject, html, text, category: 'auth' };
    }

    case 'account_activated': {
      const subject = 'Your BizVoxa Account Has Been Activated';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        preheader: `${vars.companyName || 'Your workspace'} is now active on ${vars.planName || 'BizVoxa'}.`,
        badgeText: 'Workspace Active',
        badgeTone: 'teal',
        heading: 'Your BizVoxa account is active',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">Great news! Both your email address and subscription payment have been verified. <strong>${company}</strong> is now live and ready to use.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Active Plan', vars.planName],
            ['Billing Cycle', vars.billingInterval],
            ['Reference', vars.referenceId],
          ])}
          <p style="margin:14px 0 0 0;">All features included in <strong>${plan}</strong> have been automatically enabled for your workspace.</p>`,
        ctaLabel: 'Open BizVoxa Dashboard',
        ctaUrl: dashboardUrl,
      });
      const text = `Your BizVoxa account (${vars.companyName || ''}) is now active on ${vars.planName || 'your plan'}. Open dashboard: ${dashboardUrl}`;
      return { event, label: 'Account Activated', subject, html, text, category: 'auth' };
    }

    case 'payment_received': {
      const subject = 'Payment Received – BizVoxa Subscription';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        preheader: `We received your payment${vars.amountLabel ? ` of ${vars.amountLabel}` : ''} for BizVoxa.`,
        badgeText: 'Payment Received',
        badgeTone: 'teal',
        heading: 'We received your payment',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">Thank you! Your verified payment for <strong>${company}</strong> has been recorded successfully.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Plan', vars.planName],
            ['Amount', vars.amountLabel],
            ['Method', vars.paymentMethod],
            ['Reference', vars.referenceId],
          ])}`,
        ctaLabel: 'View Billing & Invoices',
        ctaUrl: billingUrl,
      });
      const text = `Payment received for ${vars.companyName || 'BizVoxa'}${vars.amountLabel ? ` (${vars.amountLabel})` : ''}. Ref: ${vars.referenceId || 'N/A'}. View billing: ${billingUrl}`;
      return { event, label: 'Payment Received', subject, html, text, category: 'billing' };
    }

    case 'payment_pending_review': {
      const subject = 'Payment Verification Pending – BizVoxa';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        preheader: 'Your manual payment details were submitted and are awaiting Super Admin review.',
        badgeText: 'Verification Pending',
        badgeTone: 'amber',
        heading: 'Your payment is pending verification',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">We have received your manual payment submission for <strong>${company}</strong>. Our verification team will review your transaction reference and proof before activating paid access.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Selected Plan', vars.planName],
            ['Amount', vars.amountLabel],
            ['Method', vars.paymentMethod],
            ['UTR / Reference', vars.referenceId],
          ])}
          <p style="margin:14px 0 0 0;">Please keep your workspace in pending status until you receive an approval email.</p>`,
        ctaLabel: 'Check Activation Status',
        ctaUrl: activateUrl,
      });
      const text = `Payment submission received for ${vars.companyName || 'BizVoxa'} (Ref: ${vars.referenceId || 'N/A'}). Status: Pending manual verification. Check status: ${activateUrl}`;
      return { event, label: 'Payment Verification Pending', subject, html, text, category: 'billing' };
    }

    case 'payment_approved': {
      const subject = 'Your Payment Has Been Approved – BizVoxa';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        preheader: `Your payment for ${vars.planName || 'BizVoxa'} has been verified and approved.`,
        badgeText: 'Approved',
        badgeTone: 'teal',
        heading: 'Your payment has been approved',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">A BizVoxa administrator has verified and approved your payment for <strong>${company}</strong>.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Plan', vars.planName],
            ['Amount', vars.amountLabel],
            ['Reference', vars.referenceId],
          ])}
          <p style="margin:14px 0 0 0;">If your email address is already verified, your workspace and plan entitlements are now unlocked.</p>`,
        ctaLabel: 'Open Workspace',
        ctaUrl: dashboardUrl,
      });
      const text = `Your payment for ${vars.companyName || 'BizVoxa'} (${vars.planName || ''}) has been approved. Open workspace: ${dashboardUrl}`;
      return { event, label: 'Payment Approved', subject, html, text, category: 'billing' };
    }

    case 'payment_rejected': {
      const subject = 'Payment Could Not Be Verified – BizVoxa';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        preheader: 'Your manual payment submission requires attention before activation.',
        badgeText: 'Action Needed',
        badgeTone: 'red',
        heading: 'Payment could not be verified',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">We were unable to verify your recent payment submission for <strong>${company}</strong>. Your account remains inactive until a valid payment is confirmed.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Selected Plan', vars.planName],
            ['Reference', vars.referenceId],
            ['Reason', vars.rejectionReason || 'Transaction reference or payment proof could not be matched.'],
          ])}
          <p style="margin:14px 0 0 0;"><strong>Next steps:</strong> Re-submit a valid UTR/transaction reference and clear screenshot, or reply to ${escapeEmailHtml(supportEmail)} for assistance.</p>`,
        ctaLabel: 'Resubmit Payment Details',
        ctaUrl: activateUrl,
      });
      const text = `Payment rejected for ${vars.companyName || 'BizVoxa'}. Reason: ${vars.rejectionReason || 'Could not be matched'}. Next step: Resubmit at ${activateUrl} or contact ${supportEmail}.`;
      return { event, label: 'Payment Rejected', subject, html, text, category: 'billing' };
    }

    case 'subscription_activated': {
      const subject = 'Your BizVoxa Subscription Is Now Active';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        preheader: `${vars.planName || 'Your subscription'} is now active for ${vars.companyName || 'your workspace'}.`,
        badgeText: 'Subscription Active',
        badgeTone: 'teal',
        heading: 'Subscription activated',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">Your <strong>${plan}</strong> subscription for <strong>${company}</strong> is now active.</p>
          ${detailRows([
            ['Plan', vars.planName],
            ['Billing Cycle', vars.billingInterval],
            ['Next Renewal', vars.expiryDate],
          ])}`,
        ctaLabel: 'Manage Subscription',
        ctaUrl: billingUrl,
      });
      return { event, label: 'Subscription Activated', subject, html, text: `Your ${vars.planName || 'BizVoxa'} subscription is active. Manage: ${billingUrl}`, category: 'subscription' };
    }

    case 'subscription_renewed': {
      const subject = 'Your BizVoxa Subscription Has Been Renewed';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        badgeText: 'Renewed',
        badgeTone: 'teal',
        heading: 'Subscription renewed successfully',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">Your <strong>${plan}</strong> subscription for <strong>${company}</strong> has been renewed with uninterrupted access.</p>
          ${detailRows([
            ['Plan', vars.planName],
            ['Amount', vars.amountLabel],
            ['Renewed Through', vars.expiryDate],
            ['Reference', vars.referenceId],
          ])}`,
        ctaLabel: 'View Billing History',
        ctaUrl: billingUrl,
      });
      return { event, label: 'Subscription Renewed', subject, html, text: `Your ${vars.planName || 'BizVoxa'} subscription has been renewed through ${vars.expiryDate || 'the next period'}.`, category: 'subscription' };
    }

    case 'subscription_expired': {
      const subject = 'Your BizVoxa Subscription Has Expired';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        badgeText: 'Expired',
        badgeTone: 'amber',
        heading: 'Your subscription has expired',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">The <strong>${plan}</strong> subscription for <strong>${company}</strong> has expired. Paid modules remain restricted until the subscription is renewed.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Previous Plan', vars.planName],
            ['Expired On', vars.expiryDate],
          ])}`,
        ctaLabel: 'Renew Plan Now',
        ctaUrl: billingUrl,
      });
      return { event, label: 'Subscription Expired', subject, html, text: `Your ${vars.planName || 'BizVoxa'} subscription has expired. Renew at: ${billingUrl}`, category: 'subscription' };
    }

    case 'subscription_cancelled': {
      const subject = 'Your BizVoxa Subscription Has Been Cancelled';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        badgeText: 'Cancelled',
        badgeTone: 'red',
        heading: 'Subscription cancelled',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">Your <strong>${plan}</strong> subscription for <strong>${company}</strong> has been cancelled as requested. You can reactivate anytime by selecting a plan.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Plan', vars.planName],
            ['Access Until', vars.expiryDate],
          ])}`,
        ctaLabel: 'Choose a Plan to Reactivate',
        ctaUrl: billingUrl,
      });
      return { event, label: 'Subscription Cancelled', subject, html, text: `Your ${vars.planName || 'BizVoxa'} subscription has been cancelled. Reactivate anytime at: ${billingUrl}`, category: 'subscription' };
    }

    case 'plan_upgraded': {
      const subject = 'Your Subscription Plan Has Been Upgraded – BizVoxa';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        preheader: `${vars.companyName || 'Your workspace'} has been upgraded to ${vars.planName || 'a higher plan'}.`,
        badgeText: 'Plan Upgraded',
        badgeTone: 'teal',
        heading: 'Your plan has been upgraded',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;"><strong>${company}</strong> has been upgraded from <strong>${prevPlan}</strong> to <strong>${plan}</strong>. Your new features and updated limits are now unlocked.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Previous Plan', vars.previousPlanName],
            ['New Plan', vars.planName],
            ['Amount', vars.amountLabel],
            ['Reference', vars.referenceId],
          ])}`,
        ctaLabel: 'Explore New Features',
        ctaUrl: dashboardUrl,
      });
      return { event, label: 'Plan Upgraded', subject, html, text: `Your BizVoxa workspace (${vars.companyName || ''}) was upgraded to ${vars.planName || ''}. Dashboard: ${dashboardUrl}`, category: 'subscription' };
    }

    case 'plan_downgraded': {
      const subject = 'Your Subscription Plan Has Been Changed – BizVoxa';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        badgeText: 'Plan Changed',
        badgeTone: 'blue',
        heading: 'Your subscription plan was updated',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">The plan for <strong>${company}</strong> has changed from <strong>${prevPlan}</strong> to <strong>${plan}</strong>. Plan-based module access and limits now reflect your updated subscription.</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Previous Plan', vars.previousPlanName],
            ['Current Plan', vars.planName],
            ['Effective Date', vars.expiryDate],
          ])}`,
        ctaLabel: 'Review Plan Entitlements',
        ctaUrl: billingUrl,
      });
      return { event, label: 'Plan Downgraded / Changed', subject, html, text: `Your BizVoxa plan changed to ${vars.planName || ''}. Review details: ${billingUrl}`, category: 'subscription' };
    }

    case 'password_reset': {
      const subject = 'Reset Your BizVoxa Account Password';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        preheader: 'Use this secure link to set a new password for your BizVoxa account.',
        badgeText: 'Security',
        badgeTone: 'blue',
        heading: 'Reset your password',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">We received a request to reset the password for your BizVoxa account${vars.userEmail ? ` (<strong>${escapeEmailHtml(vars.userEmail)}</strong>)` : ''}.</p>
          <p style="margin:0;">Click the button below to choose a strong new password. This link expires automatically for your security.</p>`,
        ctaLabel: 'Reset Password',
        ctaUrl: vars.actionUrl || `${origin}/reset-password`,
        secondaryNote:
          'Did not request a password reset? Ignore this email — your existing password remains unchanged.',
      });
      return { event, label: 'Password Reset', subject, html, text: `Reset your BizVoxa account password: ${vars.actionUrl || `${origin}/reset-password`}`, category: 'auth' };
    }

    case 'password_changed': {
      const subject = 'Your BizVoxa Password Has Been Changed';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        badgeText: 'Security Notice',
        badgeTone: 'amber',
        heading: 'Your password was changed',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${name},</p>
          <p style="margin:0 0 12px 0;">The password for your BizVoxa account${vars.userEmail ? ` (<strong>${escapeEmailHtml(vars.userEmail)}</strong>)` : ''} has been updated successfully.</p>
          <p style="margin:0;">If you did not make this change, contact <strong>${escapeEmailHtml(supportEmail)}</strong> immediately so we can secure your workspace.</p>`,
        ctaLabel: 'Review Account Security',
        ctaUrl: `${origin}/settings?tab=security`,
      });
      return { event, label: 'Password Changed', subject, html, text: `Your BizVoxa password was changed. If this wasn't you, contact ${supportEmail} immediately.`, category: 'auth' };
    }

    case 'admin_manual_payment_alert': {
      const subject = 'Action Required: Manual Payment Submitted – BizVoxa';
      const html = renderBizVoxaEmailHtml({
        logoUrl,
        badgeText: 'Super Admin Alert',
        badgeTone: 'amber',
        heading: 'Manual payment awaiting approval',
        bodyHtml: `<p style="margin:0 0 12px 0;">A company has submitted a manual payment that requires Super Admin review before activation/upgrade:</p>
          ${detailRows([
            ['Company', vars.companyName],
            ['Submitted By', vars.userEmail],
            ['Plan', vars.planName],
            ['Amount', vars.amountLabel],
            ['Method', vars.paymentMethod],
            ['UTR / Reference', vars.referenceId],
          ])}`,
        ctaLabel: 'Review in Super Admin Console',
        ctaUrl: adminUrl,
      });
      return {
        event,
        label: 'Super Admin Manual Payment Alert',
        subject,
        html,
        text: `Manual payment submitted by ${vars.companyName || 'Unknown'} (${vars.userEmail || ''}) for ${vars.planName || ''}, Ref: ${vars.referenceId || 'N/A'}. Review at ${adminUrl}`,
        category: 'admin',
      };
    }
  }
}

export const ALL_LIFECYCLE_EVENTS: readonly LifecycleEmailEvent[] = [
  'email_verification',
  'account_activated',
  'payment_received',
  'payment_pending_review',
  'payment_approved',
  'payment_rejected',
  'subscription_activated',
  'subscription_renewed',
  'subscription_expired',
  'subscription_cancelled',
  'plan_upgraded',
  'plan_downgraded',
  'password_reset',
  'password_changed',
  'admin_manual_payment_alert',
] as const;

/**
 * Copy-ready Supabase Auth Go-template HTML + Subjects (`Authentication → Email Templates`).
 * Note: To replace `"Supabase Auth" <noreply@mail.app.supabase.io>` sender header with
 * `BizVoxa <Support@BizVoxa.Top>`, enable Custom SMTP (e.g., Brevo SMTP) in Supabase Dashboard.
 */
export function getSupabaseAuthEmailTemplates(siteOriginOverride?: string): SupabaseAuthTemplateSpec[] {
  const origin = (siteOriginOverride ?? getSiteOrigin()).replace(/\/+$/, '');
  const logoUrl = getBrandLogoUrl(origin);

  return [
    {
      id: 'confirmation',
      supabaseSettingName: 'Confirm signup',
      subject: 'Verify Your Email Address – BizVoxa',
      html: renderBizVoxaEmailHtml({
        logoUrl,
        preheader: 'Verify your email address to activate your BizVoxa workspace.',
        badgeText: 'Email Verification',
        badgeTone: 'blue',
        heading: 'Verify your email address',
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello,</p>
          <p style="margin:0 0 12px 0;">Welcome to <strong>BizVoxa</strong>! Confirm <strong>{{ .Email }}</strong> using the button below to verify your email address and continue workspace activation.</p>`,
        ctaLabel: 'Verify Email Address',
        ctaUrl: '{{ .SiteURL }}/auth/verify?token_hash={{ .TokenHash }}&type=signup&next=%2Fonboarding%2Factivate',
        secondaryNote:
          'Dashboard access unlocks only after both email verification and subscription payment confirmation are complete. If you did not sign up for BizVoxa, ignore this email.',
      }),
    },
    {
      id: 'recovery',
      supabaseSettingName: 'Reset password',
      subject: 'Reset Your BizVoxa Account Password',
      html: renderBizVoxaEmailHtml({
        logoUrl,
        preheader: 'Reset your BizVoxa account password securely.',
        badgeText: 'Security',
        badgeTone: 'blue',
        heading: 'Reset your BizVoxa password',
        bodyHtml: `<p style="margin:0 0 12px 0;">We received a request to reset the password for <strong>{{ .Email }}</strong> on BizVoxa.</p>
          <p style="margin:0;">Use the button below to choose a new password. This link expires automatically.</p>`,
        ctaLabel: 'Reset Password',
        ctaUrl: '{{ .SiteURL }}/auth/verify?token_hash={{ .TokenHash }}&type=recovery&next=%2Freset-password',
        secondaryNote: 'If you did not request a password reset, no action is needed.',
      }),
    },
    {
      id: 'invite',
      supabaseSettingName: 'Invite user',
      subject: 'You Have Been Invited to Join a BizVoxa Workspace',
      html: renderBizVoxaEmailHtml({
        logoUrl,
        badgeText: 'Team Invitation',
        badgeTone: 'teal',
        heading: 'You are invited to BizVoxa',
        bodyHtml: `<p style="margin:0 0 12px 0;">You have been invited to collaborate inside a BizVoxa workspace using <strong>{{ .Email }}</strong>.</p>
          <p style="margin:0;">Accept your invitation below to set up your access.</p>`,
        ctaLabel: 'Accept Invitation',
        ctaUrl: '{{ .SiteURL }}/auth/verify?token_hash={{ .TokenHash }}&type=invite&next=%2Fdashboard',
      }),
    },
    {
      id: 'magic_link',
      supabaseSettingName: 'Magic link',
      subject: 'Your BizVoxa Sign-In Link',
      html: renderBizVoxaEmailHtml({
        logoUrl,
        badgeText: 'One-Time Sign-In',
        badgeTone: 'teal',
        heading: 'Sign in to BizVoxa',
        bodyHtml: `<p style="margin:0 0 12px 0;">Use the secure one-time link below to sign in to <strong>{{ .Email }}</strong> on BizVoxa.</p>`,
        ctaLabel: 'Sign In to BizVoxa',
        ctaUrl: '{{ .SiteURL }}/auth/verify?token_hash={{ .TokenHash }}&type=magiclink&next=%2Fdashboard',
        secondaryNote: 'Never share sign-in links with anyone.',
      }),
    },
    {
      id: 'email_change',
      supabaseSettingName: 'Change email address',
      subject: 'Confirm Your New Email Address – BizVoxa',
      html: renderBizVoxaEmailHtml({
        logoUrl,
        badgeText: 'Email Update',
        badgeTone: 'amber',
        heading: 'Confirm your new email address',
        bodyHtml: `<p style="margin:0 0 12px 0;">Confirm updating your BizVoxa account email to <strong>{{ .NewEmail }}</strong> using the button below.</p>`,
        ctaLabel: 'Confirm Email Change',
        ctaUrl: '{{ .SiteURL }}/auth/verify?token_hash={{ .TokenHash }}&type=email_change&next=%2Fsettings',
      }),
    },
  ];
}

export function renderLifecycleEmailWithOverride(
  event: LifecycleEmailEvent,
  vars: EmailTemplateVars = {},
  override?: EmailTemplateOverride | null,
  siteOriginOverride?: string
): RenderedEmailTemplate & { isCustomized: boolean } {
  const base = renderLifecycleEmail(event, vars, siteOriginOverride);
  if (!override || !override.is_active) {
    return { ...base, isCustomized: false };
  }
  const origin = (siteOriginOverride ?? getSiteOrigin()).replace(/\/+$/, '');
  const logoUrl = getBrandLogoUrl(origin);
  const subject = applyTemplatePlaceholders(override.subject_template, vars, { escapeHtml: false }).trim() || base.subject;
  const heading = applyTemplatePlaceholders(override.heading_template, vars, { escapeHtml: false }).trim() || base.label;
  // Escape both literal template markup and interpolated variables so custom text cannot inject unsafe HTML/JS
  const rawBody = applyTemplatePlaceholders(escapeEmailHtml(override.body_html_template), vars, { escapeHtml: true });
  const bodyHtml = rawBody
    .split(/\n{2,}/)
    .map((para) => `<p style="margin:0 0 12px 0;">${para.replace(/\n/g, '<br />')}</p>`)
    .join('');
  const defaultActionUrl =
    event === 'account_activated' || event === 'payment_approved' || event === 'plan_upgraded'
      ? `${origin}/dashboard`
      : event === 'admin_manual_payment_alert'
        ? `${origin}/admin`
        : event === 'password_reset'
          ? `${origin}/reset-password`
          : event === 'password_changed'
            ? `${origin}/settings?tab=security`
            : ['payment_received', 'subscription_activated', 'subscription_renewed', 'subscription_expired', 'subscription_cancelled', 'plan_downgraded'].includes(event)
              ? `${origin}/settings/billing`
              : `${origin}/onboarding/activate`;
  const ctaUrl = vars.actionUrl || defaultActionUrl;
  const ctaLabel = override.cta_label?.trim() || undefined;
  const badgeText = override.badge_text?.trim() || undefined;
  const badgeTone = override.badge_tone ?? 'teal';
  const secondaryNote = override.secondary_note?.trim()
    ? applyTemplatePlaceholders(escapeEmailHtml(override.secondary_note.trim()), vars, { escapeHtml: true })
    : undefined;
  const html = renderBizVoxaEmailHtml({
    logoUrl,
    preheader: subject,
    badgeText,
    badgeTone,
    heading,
    bodyHtml,
    ctaLabel,
    ctaUrl,
    secondaryNote,
  });
  const text = override.text_template?.trim()
    ? applyTemplatePlaceholders(override.text_template.trim(), vars, { escapeHtml: false })
    : `${heading}\n\n${applyTemplatePlaceholders(override.body_html_template, vars, { escapeHtml: false })}\n\n${ctaLabel ? `${ctaLabel}: ${ctaUrl}` : ctaUrl}`;
  return {
    ...base,
    label: override.label?.trim() || base.label,
    subject,
    html,
    text,
    isCustomized: true,
  };
}

export async function loadActiveEmailTemplateOverride(
  event: LifecycleEmailEvent
): Promise<EmailTemplateOverride | null> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }
  try {
    const admin = createServiceClient();
    const { data } = await admin
      .from('email_templates')
      .select('event_key, label, subject_template, heading_template, body_html_template, text_template, cta_label, badge_text, badge_tone, secondary_note, is_active')
      .eq('event_key', event)
      .eq('is_active', true)
      .maybeSingle();
    return (data as EmailTemplateOverride | null) ?? null;
  } catch {
    return null;
  }
}

export async function sendLifecycleEmail(
  event: LifecycleEmailEvent,
  recipient: { email: string; name?: string },
  vars: EmailTemplateVars = {},
  options?: { tags?: string[]; idempotencyKey?: string; siteOrigin?: string; tenantId?: string; skipOverride?: boolean }
): Promise<SendEmailResult & { subject: string; deduplicated?: boolean; customized?: boolean }> {
  const dbEnabled = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

  // Deduplicate retries using email_delivery_logs.idempotency_key
  if (dbEnabled && options?.idempotencyKey) {
    try {
      const admin = createServiceClient();
      const { data: existing } = await admin
        .from('email_delivery_logs')
        .select('id, status, subject, message_id, provider')
        .eq('idempotency_key', options.idempotencyKey)
        .in('status', ['sent', 'dry_run'])
        .maybeSingle();
      if (existing) {
        return {
          provider: (existing.provider === 'smtp' ? 'smtp' : 'brevo'),
          dryRun: existing.status === 'dry_run',
          messageId: existing.message_id ?? undefined,
          subject: existing.subject,
          deduplicated: true,
        };
      }
    } catch {
      // fail open on log table check so critical emails are never blocked
    }
  }

  const override = options?.skipOverride ? null : await loadActiveEmailTemplateOverride(event);
  const rendered = renderLifecycleEmailWithOverride(
    event,
    { ...vars, recipientName: vars.recipientName ?? recipient.name, userEmail: vars.userEmail ?? recipient.email },
    override,
    options?.siteOrigin
  );
  const adapter = new BrevoEmailAdapter(process.env.BREVO_API_KEY);
  try {
    const result = await adapter.sendEmail({
      to: [recipient],
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      tags: options?.tags ?? ['bizvoxa', event],
      idempotencyKey: options?.idempotencyKey,
    });
    if (dbEnabled) {
      await createServiceClient()
        .from('email_delivery_logs')
        .insert({
          event_key: event,
          recipient_email: recipient.email,
          subject: rendered.subject,
          provider: result.provider,
          status: result.dryRun ? 'dry_run' : 'sent',
          message_id: result.messageId ?? null,
          idempotency_key: options?.idempotencyKey ?? null,
          tenant_id: options?.tenantId ?? null,
          metadata: { customized: rendered.isCustomized },
        })
        .then(() => undefined, () => undefined);
    }
    return { ...result, subject: rendered.subject, customized: rendered.isCustomized };
  } catch (err) {
    if (dbEnabled) {
      await createServiceClient()
        .from('email_delivery_logs')
        .insert({
          event_key: event,
          recipient_email: recipient.email,
          subject: rendered.subject,
          provider: 'brevo',
          status: 'failed',
          error_code: err instanceof Error ? err.message.slice(0, 120) : 'email_failed',
          idempotency_key: options?.idempotencyKey ?? null,
          tenant_id: options?.tenantId ?? null,
          metadata: { customized: rendered.isCustomized },
        })
        .then(() => undefined, () => undefined);
    }
    throw err;
  }
}
