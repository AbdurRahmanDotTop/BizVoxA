/**
 * Meta WhatsApp Flows JSON Schema Validator (PRD-02 §6.10, PRD-P7 §P7.3).
 * Validates Flow JSON structure before submission to Meta Flow Manager:
 * - Supported version format (3.0+)
 * - Unique screen IDs
 * - At least one terminal screen
 * - Routing model / navigate targets resolve to defined screens
 * - No executable JS / forbidden script tags in layout text
 */

import { z } from 'zod';

const FlowScreenSchema = z.object({
  id: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/, 'Screen ID must be UPPER_SNAKE_CASE'),
  title: z.string().trim().min(1).max(120),
  terminal: z.boolean().optional(),
  success: z.boolean().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  layout: z.object({
    type: z.literal('SingleColumnLayout'),
    children: z.array(z.record(z.string(), z.unknown())).min(1),
  }),
});

const MetaFlowSchema = z.object({
  version: z.string().regex(/^\d+\.\d+$/, 'Version must follow major.minor (e.g. "3.0" or "6.0")'),
  data_api_version: z.string().regex(/^\d+\.\d+$/).optional(),
  routing_model: z.record(z.string(), z.array(z.string())).optional(),
  screens: z.array(FlowScreenSchema).min(1).max(50),
});

export interface FlowValidationResult {
  valid: boolean;
  version?: string;
  screenCount?: number;
  terminalScreens?: string[];
  errors: string[];
}

export function validateMetaFlowJson(raw: unknown): FlowValidationResult {
  const serialized = JSON.stringify(raw ?? {});
  if (Buffer.byteLength(serialized, 'utf8') > 1_000_000) {
    return { valid: false, errors: ['Flow JSON exceeds 1 MB maximum payload limit.'] };
  }

  const parsed = MetaFlowSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
    };
  }

  const errors: string[] = [];
  const majorVersion = Number(parsed.data.version.split('.')[0]);
  if (majorVersion < 3) {
    errors.push(`version: Meta WhatsApp Flows requires version >= 3.0 (got ${parsed.data.version}).`);
  }

  const screenIds = new Set<string>();
  const terminalScreens: string[] = [];
  for (const screen of parsed.data.screens) {
    if (screenIds.has(screen.id)) {
      errors.push(`screens: duplicate screen id "${screen.id}".`);
    }
    screenIds.add(screen.id);
    if (screen.terminal) terminalScreens.push(screen.id);
  }

  if (terminalScreens.length === 0) {
    errors.push('screens: at least one screen must set terminal: true.');
  }

  if (parsed.data.routing_model) {
    for (const [fromId, targets] of Object.entries(parsed.data.routing_model)) {
      if (!screenIds.has(fromId)) {
        errors.push(`routing_model: source screen "${fromId}" is not defined in screens.`);
      }
      for (const target of targets) {
        if (!screenIds.has(target)) {
          errors.push(`routing_model: target screen "${target}" (from "${fromId}") is not defined in screens.`);
        }
      }
    }
  }

  if (/<script\b|javascript:/i.test(serialized)) {
    errors.push('layout: executable script markup is forbidden inside Flow JSON.');
  }

  return {
    valid: errors.length === 0,
    version: parsed.data.version,
    screenCount: parsed.data.screens.length,
    terminalScreens,
    errors,
  };
}
