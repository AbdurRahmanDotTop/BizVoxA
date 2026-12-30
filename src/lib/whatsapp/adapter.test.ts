import { describe, expect, it } from 'vitest';
import {
  CarouselTemplateSchema,
  classifyMetaError,
  detectOptOutKeyword,
} from './adapter';
import {
  evaluateCoexistenceEligibility,
  normalizeCoexistenceEchoes,
} from './coexistence';

describe('Phase 3: Meta WhatsApp adapter & hygiene', () => {
  it('classifies auth 190 as permanent + pauses connection without retry storm', () => {
    const res = classifyMetaError(400, 190);
    expect(res.category).toBe('permanent_auth');
    expect(res.shouldRetry).toBe(false);
    expect(res.shouldPauseConnection).toBe(true);
  });

  it('classifies 429 / 130429 as retryable throttle', () => {
    expect(classifyMetaError(429, 130429).shouldRetry).toBe(true);
    expect(classifyMetaError(400, 131047).shouldRetry).toBe(false);
  });

  it('detects English, Hindi, and Marathi opt-out keywords', () => {
    expect(detectOptOutKeyword('STOP!')).toBe('stop');
    expect(detectOptOutKeyword('Unsubscribe')).toBe('unsubscribe');
    expect(detectOptOutKeyword('बंद करें')).toBe('बंद करें');
    expect(detectOptOutKeyword('थांबवा')).toBe('थांबवा');
    expect(detectOptOutKeyword('Can I stop by tomorrow at 5?')).toBeNull();
  });

  it('validates carousel templates (2-10 cards)', () => {
    const valid = CarouselTemplateSchema.safeParse({
      name: 'spring_offer',
      language: 'en',
      bodyText: 'Check our latest slots:',
      cards: [
        { headerMediaHandle: 'h1', bodyText: 'Card 1', buttons: [{ type: 'QUICK_REPLY', text: 'Book' }] },
        { headerMediaHandle: 'h2', bodyText: 'Card 2', buttons: [{ type: 'QUICK_REPLY', text: 'Info' }] },
      ],
    });
    expect(valid.success).toBe(true);
    expect(
      CarouselTemplateSchema.safeParse({ name: 'bad', language: 'en', bodyText: 'x', cards: [] }).success
    ).toBe(false);
  });

  it('gates Coexistence strictly and suppresses automation on mobile echo messages', () => {
    expect(
      evaluateCoexistenceEligibility({
        featureFlagEnabled: false,
        countryCode: 'IN',
        metaEligibilityConfirmed: true,
        appVersionEligible: true,
      }).eligible
    ).toBe(false);

    const echoes = normalizeCoexistenceEchoes({
      entry: [
        {
          changes: [
            {
              field: 'smb_message_echoes',
              value: {
                metadata: { phone_number_id: '123456' },
                message_echoes: [
                  { id: 'wamid.ECHO1', to: '917542908913', timestamp: '1767090000', text: { body: 'Hi from phone!' } },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(echoes).toHaveLength(1);
    expect(echoes[0].suppressAutomations).toBe(true);
    expect(echoes[0].suppressAiAutoReply).toBe(true);
    expect(echoes[0].isCoexistenceEcho).toBe(true);
  });
});
