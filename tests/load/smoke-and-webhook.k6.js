import http from 'k6/http';
import { check } from 'k6';

/**
 * BizVoxa k6 Load & Race-Condition Harness (PRD-01 §13, PRD-P10 §P10.3).
 * Run against local/staging ONLY — never target live customer production!
 */
export const options = {
  scenarios: {
    public_pricing_smoke: {
      executor: 'constant-vus',
      vus: 10,
      duration: '15s',
    },
    webhook_unsigned_rejection: {
      executor: 'shared-iterations',
      vus: 5,
      iterations: 20,
      exec: 'testUnsignedWebhook',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<500'],
  },
};

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:3000';

export default function () {
  const res = http.get(`${BASE}/api/public/cms/pricing`);
  check(res, {
    'pricing returns 200': (r) => r.status === 200,
    'contains 5 plans': (r) => r.json('plans.length') === 5,
  });
}

export function testUnsignedWebhook() {
  const res = http.post(`${BASE}/api/whatsapp/webhook`, '{"entry":[]}', {
    headers: { 'Content-Type': 'application/json' },
  });
  check(res, {
    'unsigned webhook rejected (401/403)': (r) => r.status === 401 || r.status === 403,
  });
}
