import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  META_SUPPORTED_CURRENCIES,
  buildMetaWhatsAppPricingFaqs,
  formatMetaRateDisplay,
} from './meta-pricing-catalog';
import {
  extractMetaDocLinksAndMarkers,
  isAllowedMetaUrl,
  parseEffectiveDateFromText,
  parseMetaListRatesSheet,
  parseMetaVolumeTiersSheet,
  parseXlsxWorkbook,
} from './meta-pricing-sync';

function buildMinimalXlsx(sheets: Record<string, string[][]>): Uint8Array {
  const sheetNames = Object.keys(sheets);
  const files: Record<string, Uint8Array> = {
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetNames
        .map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0"?><Relationships>${sheetNames
        .map(
          (_n, i) =>
            `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('')}</Relationships>`
    ),
  };

  sheetNames.forEach((name, idx) => {
    const rows = sheets[name];
    const rowXml = rows
      .map((r, rIdx) => {
        const cells = r
          .map((val, cIdx) => {
            const col = String.fromCharCode(65 + cIdx);
            if (val === '') return `<c r="${col}${rIdx + 1}" s="1"/>`;
            return `<c r="${col}${rIdx + 1}" t="inlineStr"><is><t>${val
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')}</t></is></c>`;
          })
          .join('');
        return `<row r="${rIdx + 1}">${cells}</row>`;
      })
      .join('');
    files[`xl/worksheets/sheet${idx + 1}.xml`] = strToU8(
      `<?xml version="1.0"?><worksheet><sheetData>${rowXml}</sheetData></worksheet>`
    );
  });

  return zipSync(files);
}

describe('Meta WhatsApp pricing sync engine & catalog', () => {
  it('enforces strict HTTPS Meta-only URL allowlist (SSRF protection)', () => {
    expect(isAllowedMetaUrl('https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing')).toBe(true);
    expect(isAllowedMetaUrl('https://scontent.fpat2-1.fna.fbcdn.net/v/t39.8562-6/file.csv')).toBe(true);
    expect(isAllowedMetaUrl('http://developers.facebook.com/pricing')).toBe(false);
    expect(isAllowedMetaUrl('https://evil.example.com/rates.csv')).toBe(false);
    expect(isAllowedMetaUrl('https://169.254.169.254/latest/meta-data')).toBe(false);
  });

  it('parses effective dates from Meta labels cleanly', () => {
    expect(parseEffectiveDateFromText('INR rates effective Jan. 1, 2027')).toBe('2027-01-01');
    expect(parseEffectiveDateFromText('Tarifs USD en vigueur au 1er janv. 2027')).toBe('2027-01-01');
    expect(parseEffectiveDateFromText('Cost per message in INR, effective October 1, 2026')).toBe('2026-10-01');
    expect(parseEffectiveDateFromText('USD list rates')).toBeNull();
  });

  it('extracts official rate-card links and policy markers from Meta HTML JSON', () => {
    const mockHtml = `
      "href":"https:\\/\\/scontent.fpat2-1.fna.fbcdn.net\\/v\\/t39.8562-6\\/inr_2027.csv","target":null},"isEagerLoaded":false,"children":["INR rates effective Jan. 1, 2027"]}
      "href":"https:\\/\\/evil.example.com\\/fake.csv","target":null},"isEagerLoaded":false,"children":["USD rates effective Jan. 1, 2027"]}
      Rate cards effective January 1, 2027
      first 1,000 service messages each month
      Meta Business Agent per-message updates
      migrated to INR by December 31, 2026
      47 markets on its rate card
    `;
    const { links, markers } = extractMetaDocLinksAndMarkers(mockHtml);
    expect(links).toHaveLength(1);
    expect(links[0].currencyCode).toBe('INR');
    expect(links[0].effectiveDate).toBe('2027-01-01');
    expect(markers.freeServiceMessageAllowance).toBe(1000);
    expect(markers.hasMetaBusinessAgent).toBe(true);
    expect(markers.hasIndiaInrMigrationNotice).toBe(true);
    expect(markers.marketsCountOnPage).toBe(47);
  });

  it('parses multi-sheet XLSX list rates and volume tiers using fflate', () => {
    const markets = Array.from({ length: 40 }, (_, i) => [
      i === 0 ? 'India' : `Market ${i + 1}`,
      'INR',
      '0.8631',
      '0.115',
      '0.115',
      i === 0 ? '2.4971' : 'n/a',
      '0.115',
      '$2.00 USD / 1 M (million) tokens',
    ]);
    const xlsx = buildMinimalXlsx({
      'List rates': [
        ['Cost per message in INR on the WhatsApp Business Platform, effective January 1, 2027', '', '', '', '', '', '', ''],
        ['Market', 'Currency', 'Marketing', 'Utility', 'Authentication', 'Authentication-International', 'Service', 'Meta Business Agent'],
        ...markets,
      ],
      'Volume tiers': [
        ['Cost per message in INR, effective January 1, 2027', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
        ['', 'Currency', 'From', 'To', 'Rate type', 'Rate', 'vs. List rate', 'From', 'To', 'Rate type', 'Rate', 'vs. List rate', 'From', 'To', 'Rate type', 'Rate', 'vs. List rate'],
        ['India', 'INR', '0', '25000000', 'List rate', '0.115', '0.0', '0', '750000', 'List rate', '0.115', '0.0', '0', '750000', 'List rate', '2.4971', '0.0'],
      ],
    });
    const wb = parseXlsxWorkbook(xlsx);
    expect(wb.sheetOrder).toEqual(['List rates', 'Volume tiers']);
    const listRes = parseMetaListRatesSheet(wb.sheets['List rates'], 'INR');
    expect(listRes.errors).toEqual([]);
    expect(listRes.effectiveDate).toBe('2027-01-01');
    const indiaMkt = listRes.rows.find((r) => r.market === 'India' && r.category === 'marketing');
    expect(indiaMkt?.rate_decimal).toBe(0.8631);
    expect(indiaMkt?.rate_display).toBe('₹0.8631');

    const volRes = parseMetaVolumeTiersSheet(wb.sheets['Volume tiers'], 'INR');
    expect(volRes.rows.length).toBeGreaterThanOrEqual(3);
  });

  it('builds all 15 comprehensive FAQs dynamically without stale hardcoded numbers when unsynced', () => {
    expect(META_SUPPORTED_CURRENCIES).toHaveLength(16);
    const unsynced = buildMetaWhatsAppPricingFaqs({
      effectiveDate: null,
      lastVerifiedAt: null,
      verificationStatus: 'awaiting_first_sync',
      currenciesCount: 16,
      marketsCount: 47,
    });
    expect(unsynced).toHaveLength(15);
    expect(unsynced[0].answer).toContain('pending official Meta rate-card verification');
    expect(unsynced[0].answer).not.toContain('₹0.8631');

    const synced = buildMetaWhatsAppPricingFaqs({
      effectiveDate: '2027-01-01',
      lastVerifiedAt: '2027-01-01T03:00:00Z',
      verificationStatus: 'verified',
      currenciesCount: 16,
      marketsCount: 47,
      indiaInrRates: {
        marketing: formatMetaRateDisplay(0.8631, 'INR'),
        utility: formatMetaRateDisplay(0.115, 'INR'),
        authentication: formatMetaRateDisplay(0.115, 'INR'),
        service: formatMetaRateDisplay(0.115, 'INR'),
      },
    });
    expect(synced[0].answer).toContain('₹0.8631');
    expect(synced[14].id).toBe('meta-wa-india-inr-migration');
  });
});
