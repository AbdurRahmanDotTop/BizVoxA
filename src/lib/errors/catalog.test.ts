import { describe, expect, it } from 'vitest';
import {
  ERROR_CATALOG,
  SUPPORTED_ERROR_CODES,
  parseStatusFromError,
  resolveErrorSpec,
} from './catalog';

describe('branded error catalog', () => {
  it('covers all required HTTP error codes with clear user-facing copy', () => {
    const required = [400, 401, 403, 404, 408, 419, 422, 429, 500, 502, 503, 504];
    for (const code of required) {
      expect(SUPPORTED_ERROR_CODES).toContain(code);
      const spec = ERROR_CATALOG[code as keyof typeof ERROR_CATALOG];
      expect(spec.code).toBe(code);
      expect(spec.title.length).toBeGreaterThan(8);
      expect(spec.description.length).toBeGreaterThan(15);
      expect(spec.hint.length).toBeGreaterThan(10);
    }
  });

  it('resolves numeric and string codes cleanly and falls back to 500', () => {
    expect(resolveErrorSpec('404').shortLabel).toBe('Page Not Found');
    expect(resolveErrorSpec(403).shortLabel).toBe('Access Denied');
    expect(resolveErrorSpec(419).shortLabel).toBe('Session Expired');
    expect(resolveErrorSpec('999').code).toBe(500);
    expect(resolveErrorSpec(undefined).code).toBe(500);
  });

  it('infers known status codes from thrown errors without leaking internals', () => {
    expect(parseStatusFromError({ status: 429 })).toBe(429);
    expect(parseStatusFromError(new Error('Forbidden: missing role'))).toBe(403);
    expect(parseStatusFromError(new Error('Unauthorized access'))).toBe(401);
    expect(parseStatusFromError(new Error('Resource not found'))).toBe(404);
    expect(parseStatusFromError(new Error('Request timeout'))).toBe(504);
    expect(parseStatusFromError(new Error('Unexpected crash'))).toBe(500);
  });
});
