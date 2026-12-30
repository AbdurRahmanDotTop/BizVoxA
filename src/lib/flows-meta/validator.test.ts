import { describe, expect, it } from 'vitest';
import { validateMetaFlowJson } from './validator';

const VALID_FLOW = {
  version: '3.0',
  routing_model: {
    SERVICES: ['CONFIRM'],
    CONFIRM: [],
  },
  screens: [
    {
      id: 'SERVICES',
      title: 'Select Service',
      layout: { type: 'SingleColumnLayout', children: [{ type: 'TextHeading', text: 'Pick a service' }] },
    },
    {
      id: 'CONFIRM',
      title: 'Confirm Booking',
      terminal: true,
      layout: { type: 'SingleColumnLayout', children: [{ type: 'Footer', label: 'Confirm' }] },
    },
  ],
};

describe('validateMetaFlowJson', () => {
  it('accepts a valid v3.0 Meta Flow schema with routing and terminal screen', () => {
    const res = validateMetaFlowJson(VALID_FLOW);
    expect(res.valid).toBe(true);
    expect(res.screenCount).toBe(2);
    expect(res.terminalScreens).toEqual(['CONFIRM']);
  });

  it('rejects versions older than 3.0, missing terminal screen, broken routing targets, and script tags', () => {
    expect(validateMetaFlowJson({ ...VALID_FLOW, version: '2.1' }).valid).toBe(false);

    const noTerminal = {
      ...VALID_FLOW,
      screens: VALID_FLOW.screens.map((s) => ({ ...s, terminal: false })),
    };
    expect(validateMetaFlowJson(noTerminal).errors.join(' ')).toMatch(/terminal/i);

    const brokenRoute = {
      ...VALID_FLOW,
      routing_model: { SERVICES: ['MISSING_SCREEN'] },
    };
    expect(validateMetaFlowJson(brokenRoute).errors.join(' ')).toMatch(/MISSING_SCREEN/);

    const xssFlow = {
      ...VALID_FLOW,
      screens: [
        {
          id: 'BAD',
          title: 'Bad',
          terminal: true,
          layout: { type: 'SingleColumnLayout', children: [{ type: 'TextBody', text: '<script>alert(1)</script>' }] },
        },
      ],
      routing_model: undefined,
    };
    expect(validateMetaFlowJson(xssFlow).errors.join(' ')).toMatch(/script/i);
  });
});
