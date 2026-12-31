import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import {
  buildBrandedPdfReceipt,
  buildContactsPdfReport,
  buildUtf8CsvBytes,
  buildXlsxWorkbook,
  buildZipArchive,
  toPdfSafeText,
} from './formats';

describe('unified pure-JS export & branded PDF engine', () => {
  it('generates formula-safe UTF-8 BOM CSV bytes neutralizing CWE-1236 payloads', () => {
    const bytes = buildUtf8CsvBytes(['Name', 'Note'], [['=CMD()', 'Hello, "world"']]);
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const text = strFromU8(bytes.slice(3));
    expect(text).toContain("'=CMD()");
    expect(text).toContain('"Hello, ""world"""');
  });

  it('builds a valid multi-sheet OOXML .xlsx workbook with inlineStr cells & zero formula evaluation', () => {
    const xlsx = buildXlsxWorkbook([
      {
        name: 'Contacts / Leads:2026',
        headers: ['Name', 'Score'],
        rows: [['=HYPERLINK("bad")', 42], ['Ayesha Khan', 99]],
      },
      { name: 'Summary', headers: ['Key', 'Value'], rows: [['Total', 2]] },
    ]);
    const entries = unzipSync(xlsx);
    expect(entries['[Content_Types].xml']).toBeDefined();
    expect(entries['xl/workbook.xml']).toBeDefined();
    expect(entries['xl/styles.xml']).toBeDefined();
    const sheet1 = strFromU8(entries['xl/worksheets/sheet1.xml']);
    expect(sheet1).toContain('t="inlineStr"');
    expect(sheet1).toContain('&apos;=HYPERLINK');
    expect(sheet1).toContain('<v>42</v>');
  });

  it('builds valid multi-file ZIP archives', () => {
    const zip = buildZipArchive({ 'manifest.json': '{"ok":true}', 'notes/readme.txt': 'BizVoxa' });
    const entries = unzipSync(zip);
    expect(strFromU8(entries['manifest.json'])).toBe('{"ok":true}');
    expect(strFromU8(entries['notes/readme.txt'])).toBe('BizVoxa');
  });

  it('sanitizes non-WinAnsi currency symbols and produces real %PDF-1.4 receipt & contacts PDFs', async () => {
    expect(toPdfSafeText('₹999.00 — Paid ✓')).toBe('INR 999.00 - Paid OK');

    const receipt = await buildBrandedPdfReceipt({
      receiptNumber: 'BVX-ACT-2026-001',
      status: 'paid',
      companyName: 'Acme Pvt Ltd — Mumbai',
      companySlug: 'acme',
      planName: 'Starter',
      billingInterval: 'monthly',
      paymentGateway: 'cashfree',
      transactionRef: 'cf_ref_123',
      paidAtLabel: '31 Dec 2026, 6:00 pm',
      currency: 'INR',
      subtotalLabel: '₹999.00',
      taxLabel: '₹0.00',
      totalLabel: '₹999.00',
      customerEmail: 'owner@acme.in',
    });
    expect(strFromU8(receipt.slice(0, 5))).toBe('%PDF-');
    expect(receipt.byteLength).toBeGreaterThan(1500);

    const contactsPdf = await buildContactsPdfReport({
      companyName: 'Acme Pvt Ltd',
      filterSummary: 'All contacts',
      generatedAtLabel: '31 Dec 2026',
      headers: ['Name', 'Phone', 'Email'],
      rows: [['Ayesha', '+919999999999', 'ayesha@acme.in']],
    });
    expect(strFromU8(contactsPdf.slice(0, 5))).toBe('%PDF-');
    expect(contactsPdf.byteLength).toBeGreaterThan(1000);
  });
});
