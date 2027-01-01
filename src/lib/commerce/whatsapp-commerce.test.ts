import { describe, expect, it } from 'vitest';
import {
  extractOrderRefFromText,
  isCommerceTrigger,
  parseMetaOrderPayload,
} from './whatsapp-commerce';

describe('whatsapp-commerce helpers', () => {
  it('detects commerce triggers, tracking phrases, and native Meta orders', () => {
    expect(isCommerceTrigger('SHOP')).toBe(true);
    expect(isCommerceTrigger('show catalog please')).toBe(true);
    expect(isCommerceTrigger('my orders')).toBe(true);
    expect(isCommerceTrigger('track ORD-2027-AB12CD')).toBe(true);
    expect(isCommerceTrigger('hello friend', 'bvx_sh:var:123')).toBe(true);
    expect(isCommerceTrigger('hello', null, true)).toBe(true);
    expect(isCommerceTrigger('good morning')).toBe(false);
  });

  it('extracts order references and ignores spoofed Meta prices', () => {
    expect(extractOrderRefFromText('where is ord-2027-1a2b3c?')).toBe('ORD-2027-1A2B3C');
    expect(extractOrderRefFromText('no ref here')).toBeNull();
    expect(
      parseMetaOrderPayload({
        product_items: [
          { product_retailer_id: 'SKU-1', quantity: 2, item_price: 1 },
          { product_retailer_id: '', quantity: 5 },
          { product_retailer_id: 'SKU-2', quantity: 0 },
        ],
      })
    ).toEqual([{ sku: 'SKU-1', quantity: 2 }]);
  });
});
