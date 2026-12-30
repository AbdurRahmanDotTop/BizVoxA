import { describe, expect, it } from 'vitest';
import { BrevoEmailAdapter, renderBizVoxaEmailHtml } from './adapter';

describe('email adapter', () => {
  it('runs in dry-run mode safely when BREVO_API_KEY is unset', async () => {
    const adapter = new BrevoEmailAdapter(undefined);
    const res = await adapter.sendEmail({
      to: [{ email: 'test@example.com' }],
      subject: 'Test',
      html: '<p>Hello</p>',
      text: 'Hello',
    });
    expect(res.dryRun).toBe(true);
    expect(res.provider).toBe('brevo');
  });

  it('renders branded BizVoxa email HTML with authoritative footer identity', () => {
    const html = renderBizVoxaEmailHtml({
      heading: 'Welcome',
      bodyHtml: '<p>Ready.</p>',
    });
    expect(html).toContain('Biz');
    expect(html).toContain('Voxa');
    expect(html).toContain('Support@BizVoxa.Top');
    expect(html).toContain('421605');
  });
});
