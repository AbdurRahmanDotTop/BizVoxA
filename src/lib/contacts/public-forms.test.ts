import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONTACT_FORM_FIELDS,
  safeHexColor,
  safeRedirectUrl,
  slugifyFormSlug,
  validateContactFormSubmission,
  type ContactFormField,
} from './public-forms';

describe('tenant public contact form schema & validation', () => {
  it('validates default fields and maps standard + custom values cleanly', () => {
    const res = validateContactFormSubmission(DEFAULT_CONTACT_FORM_FIELDS, {
      full_name: 'Aarav Shah',
      phone: '+91 98200 12345',
      email: 'AARAV@Example.com',
      company: 'Shah Logistics',
      message: 'Need WhatsApp CRM pricing',
    });
    expect(res.ok).toBe(true);
    expect(res.standard).toEqual({
      name: 'Aarav Shah',
      phone: '+91 98200 12345',
      email: 'aarav@example.com',
      company: 'Shah Logistics',
    });
    expect(res.customValues).toHaveLength(1);
    expect(res.customValues[0].fieldLabel).toBe('How can we help you?');
  });

  it('enforces required, dropdown options, number min/max, date, checkbox, and pattern rules', () => {
    const custom: ContactFormField[] = [
      { id: '1', key: 'budget', label: 'Budget', type: 'number', placeholder: '', description: '', required: true, width: 'full', options: [], validation: { min: 100, max: 1000 }, mapTo: 'custom' },
      { id: '2', key: 'plan', label: 'Plan', type: 'dropdown', placeholder: '', description: '', required: true, width: 'full', options: ['Starter', 'Growth'], validation: {}, mapTo: 'custom' },
      { id: '3', key: 'services', label: 'Services', type: 'checkbox', placeholder: '', description: '', required: true, width: 'full', options: ['API', 'CRM'], validation: {}, mapTo: 'custom' },
      { id: '4', key: 'code', label: 'PIN', type: 'text', placeholder: '', description: '', required: false, width: 'full', options: [], validation: { pattern: '^\\d{6}$', patternMessage: '6 digits required' }, mapTo: 'custom' },
    ];
    const bad = validateContactFormSubmission(custom, {
      budget: '50',
      plan: 'Hack',
      services: ['API', 'Evil'],
      code: 'abc',
    });
    expect(bad.ok).toBe(false);
    expect(bad.errors.budget).toContain('at least 100');
    expect(bad.errors.plan).toContain('valid option');
    expect(bad.errors.services).toContain('Invalid option');
    expect(bad.errors.code).toBe('6 digits required');

    const good = validateContactFormSubmission(custom, {
      budget: '500',
      plan: 'Growth',
      services: ['API', 'CRM'],
      code: '421605',
    });
    expect(good.ok).toBe(true);
    expect(good.snapshot.Services).toBe('API, CRM');
  });

  it('sanitizes redirect URLs, hex colors, and slugs against XSS', () => {
    expect(safeRedirectUrl('javascript:alert(1)')).toBe('');
    expect(safeRedirectUrl('data:text/html,hi')).toBe('');
    expect(safeRedirectUrl('//evil.com')).toBe('');
    expect(safeRedirectUrl('https://bizvoxa.top/pricing')).toBe('https://bizvoxa.top/pricing');
    expect(safeRedirectUrl('/pricing')).toBe('/pricing');
    expect(safeHexColor('red; background:url(x)', '#006B5C')).toBe('#006B5C');
    expect(safeHexColor('#4F7DFF')).toBe('#4F7DFF');
    expect(slugifyFormSlug('Acme Clinic & Spa!!')).toBe('acme-clinic-spa');
  });
});
