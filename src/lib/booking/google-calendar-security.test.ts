import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signGoogleOAuthState, verifyGoogleOAuthState } from './google-calendar';

describe('Google Calendar OAuth CSRF state verification', () => {
  const origKey = process.env.OAUTH_STATE_SECRET;

  beforeEach(() => {
    process.env.OAUTH_STATE_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  });

  afterEach(() => {
    if (origKey === undefined) delete process.env.OAUTH_STATE_SECRET;
    else process.env.OAUTH_STATE_SECRET = origKey;
  });

  it('accepts valid signed state with matching cookie nonce', () => {
    const { state, nonce } = signGoogleOAuthState({
      tenantId: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      returnTo: '/bookings',
    });
    const verified = verifyGoogleOAuthState(state, nonce);
    expect(verified).not.toBeNull();
    expect(verified?.tenantId).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('rejects missing cookie nonce (login-CSRF guard)', () => {
    const { state } = signGoogleOAuthState({
      tenantId: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      returnTo: '/bookings',
    });
    expect(verifyGoogleOAuthState(state, null)).toBeNull();
    expect(verifyGoogleOAuthState(state, '')).toBeNull();
  });

  it('rejects mismatched cookie nonce and tampered signature', () => {
    const { state, nonce } = signGoogleOAuthState({
      tenantId: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      returnTo: '/bookings',
    });
    expect(verifyGoogleOAuthState(state, `${nonce}-wrong`)).toBeNull();
    const [encoded] = state.split('.');
    expect(verifyGoogleOAuthState(`${encoded}.tampered`, nonce)).toBeNull();
  });

  it('sanitizes external open-redirect returnTo values back to /bookings', () => {
    const { state, nonce } = signGoogleOAuthState({
      tenantId: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      returnTo: 'https://evil.example',
    });
    const verified = verifyGoogleOAuthState(state, nonce);
    expect(verified?.returnTo).toBe('/bookings');
  });
});
