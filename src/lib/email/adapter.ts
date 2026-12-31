/**
 * Transactional Email Provider Adapter (PRD-01 §5, PRD-P1 §P1.6).
 * Brevo REST API bootstrap + SMTP interface fallback. Never logs invite/reset links.
 * Inline-CSS table layout only — compatible with Gmail, Outlook, Apple Mail & mobile.
 */

export type EmailProvider = 'brevo' | 'smtp';

export interface SendEmailInput {
  to: { email: string; name?: string }[];
  subject: string;
  html: string;
  text: string;
  from?: { email: string; name?: string };
  replyTo?: string;
  tags?: string[];
  idempotencyKey?: string;
}

export interface SendEmailResult {
  provider: EmailProvider;
  messageId?: string;
  dryRun?: boolean;
}

export interface EmailProviderAdapter {
  readonly provider: EmailProvider;
  sendEmail(input: SendEmailInput): Promise<SendEmailResult>;
}

export const DEFAULT_EMAIL_FROM = { email: 'Support@BizVoxa.Top', name: 'BizVoxa' } as const;
export const BIZVOXA_POSTAL_ADDRESS = 'Titwala, Kalyan, Mumbai, Maharashtra, India - 421605';
export const BIZVOXA_SUPPORT_PHONES = '+91 7542908913 · +91 7320085578';

export function escapeEmailHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeEmailActionUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  // Allow Supabase Go template placeholders verbatim for Auth templates
  if (trimmed.startsWith('{{') && trimmed.endsWith('}}')) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
  } catch {
    return null;
  }
  return null;
}

export class BrevoEmailAdapter implements EmailProviderAdapter {
  readonly provider = 'brevo' as const;

  constructor(private readonly apiKey: string | undefined) {}

  async sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
    if (!this.apiKey) {
      return { provider: 'brevo', dryRun: true, messageId: 'dry-run-no-brevo-key' };
    }
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': this.apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        sender: input.from ?? DEFAULT_EMAIL_FROM,
        to: input.to,
        replyTo: { email: input.replyTo ?? DEFAULT_EMAIL_FROM.email },
        subject: input.subject,
        htmlContent: input.html,
        textContent: input.text,
        tags: input.tags,
      }),
    });
    if (!res.ok) {
      throw new Error(`Brevo email failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { messageId?: string };
    return { provider: 'brevo', messageId: data.messageId };
  }
}

export function renderBizVoxaEmailHtml(params: {
  heading: string;
  bodyHtml: string;
  preheader?: string;
  badgeText?: string;
  badgeTone?: 'teal' | 'amber' | 'red' | 'blue';
  ctaLabel?: string;
  ctaUrl?: string;
  secondaryNote?: string;
  logoUrl?: string;
  brandName?: string;
  footerNote?: string;
}): string {
  const brandName = escapeEmailHtml(params.brandName ?? 'BizVoxa');
  const safeHeading = escapeEmailHtml(params.heading);
  const safePreheader = params.preheader ? escapeEmailHtml(params.preheader) : '';
  const safeCtaUrl = sanitizeEmailActionUrl(params.ctaUrl);
  const safeLogoUrl = sanitizeEmailActionUrl(params.logoUrl);

  const badgePalette = {
    teal: { bg: '#E6F4EE', text: '#00473D', border: '#9DD6C4' },
    amber: { bg: '#FEF3C7', text: '#78350F', border: '#FCD34D' },
    red: { bg: '#FFEDE9', text: '#5D1807', border: '#F5B5A8' },
    blue: { bg: '#EBF1FF', text: '#1D4ED8', border: '#B9CEFF' },
  }[params.badgeTone ?? 'teal'];

  const brandMarkHtml = safeLogoUrl
    ? `<img src="${escapeEmailHtml(safeLogoUrl)}" alt="${brandName}" height="32" style="display:block;height:32px;width:auto;border:0;outline:none;text-decoration:none;" />`
    : `<span style="display:inline-block;width:30px;height:30px;line-height:30px;text-align:center;border-radius:8px;background:#009F88;background-image:linear-gradient(135deg,#00BFA6 0%,#4F7DFF 100%);color:#FFFFFF;font-size:15px;font-weight:800;vertical-align:middle;margin-right:8px;">B</span><span style="font-size:21px;font-weight:800;letter-spacing:-0.4px;vertical-align:middle;color:#101828;">Biz<span style="color:#009F88;">Voxa</span></span>`;

  const badgeHtml = params.badgeText
    ? `<div style="margin:0 0 14px 0;"><span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${badgePalette.bg};border:1px solid ${badgePalette.border};color:${badgePalette.text};font-size:11px;font-weight:700;letter-spacing:0.3px;text-transform:uppercase;">${escapeEmailHtml(params.badgeText)}</span></div>`
    : '';

  const ctaHtml =
    params.ctaLabel && safeCtaUrl
      ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0 18px 0;">
          <tr>
            <td align="center" style="border-radius:8px;background-color:#006B5C;">
              <a href="${escapeEmailHtml(safeCtaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;font-family:Manrope,Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px;">${escapeEmailHtml(params.ctaLabel)}</a>
            </td>
          </tr>
        </table>
        <p style="margin:0 0 8px 0;font-size:12px;line-height:18px;color:#667085;">
          If the button does not work, copy and open this link in your browser:<br />
          <a href="${escapeEmailHtml(safeCtaUrl)}" style="color:#006B5C;word-break:break-all;text-decoration:underline;">${escapeEmailHtml(safeCtaUrl)}</a>
        </p>`
      : '';

  const secondaryHtml = params.secondaryNote
    ? `<div style="margin:18px 0 0 0;padding:12px 14px;background:#F7F9FC;border:1px solid #E4E9F0;border-radius:8px;font-size:12px;line-height:19px;color:#475467;">${params.secondaryNote}</div>`
    : '';

  const footerText = params.footerNote
    ? escapeEmailHtml(params.footerNote)
    : `${brandName} &middot; Official WhatsApp Business Platform &amp; CRM<br />${BIZVOXA_POSTAL_ADDRESS}<br />Support: <a href="mailto:${DEFAULT_EMAIL_FROM.email}" style="color:#006B5C;text-decoration:none;">${DEFAULT_EMAIL_FROM.email}</a> &middot; ${BIZVOXA_SUPPORT_PHONES}`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1.0" />
    <title>${safeHeading} &ndash; ${brandName}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#F7F9FC;font-family:Manrope,Arial,Helvetica,sans-serif;color:#182230;-webkit-font-smoothing:antialiased;">
    ${safePreheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${safePreheader}</div>` : ''}
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7F9FC;padding:28px 14px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;margin:0 auto;background-color:#FFFFFF;border:1px solid #E4E9F0;border-radius:14px;overflow:hidden;box-shadow:0 4px 16px rgba(16,24,40,0.05);">
            <tr>
              <td style="height:5px;background-color:#009F88;background-image:linear-gradient(135deg,#00BFA6 0%,#4F7DFF 100%);font-size:0;line-height:0;">&nbsp;</td>
            </tr>
            <tr>
              <td style="padding:26px 32px 14px 32px;border-bottom:1px solid #F0F3F8;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="left" style="vertical-align:middle;">${brandMarkHtml}</td>
                    <td align="right" style="vertical-align:middle;font-size:11px;font-weight:700;color:#667085;text-transform:uppercase;letter-spacing:0.6px;">Official Notification</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:28px 32px 26px 32px;">
                ${badgeHtml}
                <h1 style="margin:0 0 14px 0;font-size:22px;line-height:30px;font-weight:800;letter-spacing:-0.3px;color:#101828;">${safeHeading}</h1>
                <div style="font-size:15px;line-height:24px;color:#344054;">${params.bodyHtml}</div>
                ${ctaHtml}
                ${secondaryHtml}
              </td>
            </tr>
            <tr>
              <td style="padding:18px 32px 22px 32px;background-color:#F7F9FC;border-top:1px solid #E4E9F0;font-size:12px;line-height:19px;color:#667085;">
                ${footerText}
                <div style="margin-top:10px;font-size:11px;color:#98A2B3;">&copy; ${new Date().getUTCFullYear()} ${brandName}. Pass-through Meta messaging, AI provider, and payment gateway fees are billed separately by each provider.</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
