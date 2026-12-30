/**
 * Official Meta WhatsApp Cloud API Adapter Contract, Error Classifier,
 * Carousel Template Validator & Opt-Out (STOP) Hygiene (PRD-P3).
 *
 * Official Cloud API ONLY — zero unofficial WhatsApp Web automation.
 */

import { z } from 'zod';

export type MetaErrorCategory =
  | 'retryable_throttle'
  | 'retryable_transient'
  | 'permanent_auth'
  | 'permanent_policy_or_recipient'
  | 'unknown';

export interface ClassifiedMetaError {
  category: MetaErrorCategory;
  shouldRetry: boolean;
  shouldPauseConnection: boolean;
  code: number | null;
  summary: string;
}

const THROTTLE_CODES = new Set([4, 17, 32, 613, 130429, 131048, 131056]);
const TRANSIENT_CODES = new Set([1, 2, 131000, 131016]);
const PERMANENT_AUTH_CODES = new Set([190, 102, 10, 200]);

export function classifyMetaError(httpStatus: number, metaCode?: number | null): ClassifiedMetaError {
  const code = metaCode ?? null;
  if (code !== null && PERMANENT_AUTH_CODES.has(code)) {
    return {
      category: 'permanent_auth',
      shouldRetry: false,
      shouldPauseConnection: true,
      code,
      summary: 'Meta access token revoked, expired, or missing permissions.',
    };
  }
  if (httpStatus === 401) {
    return {
      category: 'permanent_auth',
      shouldRetry: false,
      shouldPauseConnection: true,
      code,
      summary: 'Unauthorized Meta API call; pause connection and reconnect.',
    };
  }
  if (httpStatus === 429 || (code !== null && THROTTLE_CODES.has(code))) {
    return {
      category: 'retryable_throttle',
      shouldRetry: true,
      shouldPauseConnection: false,
      code,
      summary: 'Meta rate limit / pair throughput reached; retry with backoff.',
    };
  }
  if (httpStatus >= 500 || (code !== null && TRANSIENT_CODES.has(code))) {
    return {
      category: 'retryable_transient',
      shouldRetry: true,
      shouldPauseConnection: false,
      code,
      summary: 'Transient Meta platform error; retry with exponential backoff.',
    };
  }
  if (httpStatus >= 400) {
    return {
      category: 'permanent_policy_or_recipient',
      shouldRetry: false,
      shouldPauseConnection: false,
      code,
      summary: 'Non-retryable recipient, template, or 24-hour window policy error.',
    };
  }
  return {
    category: 'unknown',
    shouldRetry: false,
    shouldPauseConnection: false,
    code,
    summary: 'Unclassified Meta error.',
  };
}

const DEFAULT_OPTOUT_KEYWORDS = [
  'stop',
  'unsubscribe',
  'optout',
  'opt out',
  'cancel updates',
  'बंद करें',
  'रोकें',
  'थांबवा',
];

/** Normalizes inbound text and detects marketing opt-out intent (case-insensitive). */
export function detectOptOutKeyword(
  text: string,
  extraKeywords: readonly string[] = []
): string | null {
  const normalized = text.trim().toLowerCase().replace(/[.!?,;:]+$/g, '');
  if (!normalized) return null;
  for (const kw of [...DEFAULT_OPTOUT_KEYWORDS, ...extraKeywords]) {
    if (normalized === kw.trim().toLowerCase()) {
      return kw;
    }
  }
  return null;
}

/** Strict carousel template card schema (up to 10 cards per Meta Cloud API rules). */
export const CarouselTemplateCardSchema = z.object({
  headerMediaHandle: z.string().min(1),
  bodyText: z.string().min(1).max(160),
  buttons: z
    .array(
      z.object({
        type: z.enum(['QUICK_REPLY', 'URL']),
        text: z.string().min(1).max(25),
        url: z.string().url().optional(),
      })
    )
    .min(1)
    .max(2),
});

export const CarouselTemplateSchema = z.object({
  name: z.string().regex(/^[a-z0-9_]{1,512}$/),
  language: z.string().min(2).max(10),
  bodyText: z.string().min(1).max(1024),
  cards: z.array(CarouselTemplateCardSchema).min(2).max(10),
});

export interface WhatsAppAdapter {
  sendText(input: { phoneNumberId: string; to: string; text: string }): Promise<{ wamid: string }>;
  sendTemplate(input: {
    phoneNumberId: string;
    to: string;
    templateName: string;
    language: string;
    components?: unknown[];
  }): Promise<{ wamid: string }>;
  sendMedia(input: {
    phoneNumberId: string;
    to: string;
    kind: 'image' | 'video' | 'audio' | 'document';
    mediaIdOrLink: string;
    caption?: string;
    filename?: string;
  }): Promise<{ wamid: string }>;
  sendInteractive(input: {
    phoneNumberId: string;
    to: string;
    payload: Record<string, unknown>;
  }): Promise<{ wamid: string }>;
  sendFlow(input: {
    phoneNumberId: string;
    to: string;
    flowId: string;
    flowToken: string;
    ctaText: string;
    bodyText: string;
  }): Promise<{ wamid: string }>;
  getConnectionHealth(input: { phoneNumberId: string }): Promise<{
    qualityRating: string | null;
    messagingTier: string | null;
    verifiedName: string | null;
  }>;
}
