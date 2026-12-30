/**
 * Centralized PII & Secret Redaction Filter for audit logs, structured logs,
 * webhook traces, automation step logs, and error reporting (PRD-02 §11.2, §12).
 */

const SECRET_KEY_PATTERN =
  /(authorization|cookie|set-cookie|password|secret|token|api[-_]?key|private[-_]?key|encryption[-_]?key|x-hub-signature|signature|pan|cvv|upi[-_]?pin|bearer)/i;

const BEARER_VALUE_PATTERN = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const LONG_HEX_SECRET_PATTERN = /\b[a-f0-9]{48,}\b/gi;
const SBP_TOKEN_PATTERN = /\bsbp_[A-Za-z0-9_-]{12,}\b/g;

export function redactString(input: string): string {
  return input
    .replace(BEARER_VALUE_PATTERN, 'Bearer [REDACTED]')
    .replace(SBP_TOKEN_PATTERN, 'sbp_[REDACTED]')
    .replace(LONG_HEX_SECRET_PATTERN, '[REDACTED_HEX]');
}

export function redactUnknown(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactUnknown(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactUnknown(v, depth + 1);
      }
    }
    return out;
  }
  return '[UNSERIALIZABLE]';
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  event: string;
  request_id?: string;
  tenant_id?: string;
  duration_ms?: number;
  status_code?: number;
  error_code?: string;
  meta?: Record<string, unknown>;
}

/** Emits a single PII/secret-redacted JSON log line. */
export function emitLog(
  level: LogLevel,
  event: string,
  fields: Omit<StructuredLogEntry, 'timestamp' | 'level' | 'service' | 'event'> & {
    service?: string;
  } = {}
): void {
  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    service: fields.service ?? 'bizvoxa-web',
    event,
    ...(fields.request_id ? { request_id: fields.request_id } : {}),
    ...(fields.tenant_id ? { tenant_id: fields.tenant_id } : {}),
    ...(fields.duration_ms !== undefined ? { duration_ms: fields.duration_ms } : {}),
    ...(fields.status_code !== undefined ? { status_code: fields.status_code } : {}),
    ...(fields.error_code ? { error_code: fields.error_code } : {}),
    ...(fields.meta
      ? { meta: redactUnknown(fields.meta) as Record<string, unknown> }
      : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
