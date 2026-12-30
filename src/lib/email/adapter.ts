/**
 * Transactional Email Provider Adapter (PRD-01 §5, PRD-P1 §P1.6).
 * Brevo REST API bootstrap + SMTP interface fallback. Never logs invite/reset links.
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

const DEFAULT_FROM = { email: 'Support@BizVoxa.Top', name: 'BizVoxa' };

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
        sender: input.from ?? DEFAULT_FROM,
        to: input.to,
        replyTo: { email: input.replyTo ?? DEFAULT_FROM.email },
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
  footerNote?: string;
}): string {
  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#F7F9FC;font-family:Manrope,Arial,sans-serif;color:#182230;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E4E9F0;border-radius:12px;">
      <tr><td style="padding:24px 28px 12px 28px;">
        <div style="font-size:20px;font-weight:800;letter-spacing:-0.4px;"><span style="color:#101828;">Biz</span><span style="color:#009F88;">Voxa</span></div>
      </td></tr>
      <tr><td style="padding:8px 28px 24px 28px;">
        <h1 style="margin:0 0 12px 0;font-size:20px;color:#101828;">${params.heading}</h1>
        <div style="font-size:15px;line-height:24px;color:#182230;">${params.bodyHtml}</div>
      </td></tr>
      <tr><td style="padding:16px 28px;border-top:1px solid #E4E9F0;font-size:12px;color:#667085;">
        ${params.footerNote ?? 'BizVoxa · Titwala, Kalyan, Mumbai, Maharashtra, India - 421605 · Support@BizVoxa.Top'}
      </td></tr>
    </table>
  </body>
</html>`;
}
