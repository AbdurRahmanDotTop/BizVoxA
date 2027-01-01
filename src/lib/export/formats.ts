/**
 * Unified Pure-JS Binary Export & Branded PDF Generator.
 * Uses ONLY `pdf-lib` (MIT) and `fflate` (MIT) — ZERO native binaries,
 * ZERO vulnerable `xlsx`/`unzipper` dependencies (`npm audit` = 0).
 *
 * Security invariants:
 * - CSV reuses `buildSafeCsv()` (CWE-1236 formula-injection neutralized) + UTF-8 BOM.
 * - OOXML `.xlsx` writes strings strictly as `t="inlineStr"` (never evaluates formulas).
 * - PDF sanitizes non-WinAnsi glyphs (e.g. `₹` -> `INR `) so generation never crashes
 *   on Indian currency symbols or Unicode names.
 */

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { strToU8, zipSync } from 'fflate';
import { buildSafeCsv } from '@/lib/crm/routing-and-export';

export interface XlsxSheet {
  name: string;
  headers: readonly string[];
  rows: readonly (readonly unknown[])[];
}

function xmlEsc(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function colLetter(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sanitizeSheetName(name: string, index: number): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim();
  const base = cleaned || `Sheet${index + 1}`;
  return base.slice(0, 31);
}

/**
 * Generates a real, styled, multi-sheet OOXML `.xlsx` workbook via `fflate.zipSync`.
 * Header row uses bold white text on BizVoxa teal (`#006B5C`); body text cells
 * are strictly `inlineStr` so untrusted spreadsheet formulas cannot execute.
 */
export function buildXlsxWorkbook(sheets: readonly XlsxSheet[]): Uint8Array {
  const safeSheets = sheets.length > 0 ? sheets : [{ name: 'Data', headers: ['Empty'], rows: [] }];
  const usedNames = new Set<string>();
  const normalized = safeSheets.map((s, i) => {
    let name = sanitizeSheetName(s.name, i);
    let suffix = 2;
    while (usedNames.has(name.toLowerCase())) {
      const tail = ` ${suffix++}`;
      name = sanitizeSheetName(s.name.slice(0, 31 - tail.length) + tail, i);
    }
    usedNames.add(name.toLowerCase());
    return { ...s, name };
  });

  const files: Record<string, Uint8Array> = {};

  const sheetOverrides = normalized
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  files['[Content_Types].xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      sheetOverrides +
      `</Types>`
  );

  files['_rels/.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`
  );

  const workbookSheets = normalized
    .map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  files['xl/workbook.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>${workbookSheets}</sheets>` +
      `</workbook>`
  );

  const wbRels =
    normalized
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      )
      .join('') +
    `<Relationship Id="rId${normalized.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRels}</Relationships>`
  );

  // Minimal OOXML styles: index 0 = body, index 1 = bold white on BizVoxa #006B5C
  files['xl/styles.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2">` +
      `<font><sz val="10"/><color rgb="FF182230"/><name val="Calibri"/></font>` +
      `<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
      `</fonts>` +
      `<fills count="3">` +
      `<fill><patternFill patternType="none"/></fill>` +
      `<fill><patternFill patternType="gray125"/></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FF006B5C"/></patternFill></fill>` +
      `</fills>` +
      `<borders count="2">` +
      `<border><left/><right/><top/><bottom/><diagonal/></border>` +
      `<border><left/><right/><top/><bottom style="thin"><color rgb="FFE4E9F0"/></bottom><diagonal/></border>` +
      `</borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="2">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>` +
      `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` +
      `</cellXfs>` +
      `</styleSheet>`
  );

  normalized.forEach((sheet, idx) => {
    const colWidths = sheet.headers.map((h, cIdx) => {
      let max = String(h).length;
      for (const r of sheet.rows.slice(0, 100)) {
        const len = r[cIdx] === null || r[cIdx] === undefined ? 0 : String(r[cIdx]).length;
        if (len > max) max = len;
      }
      return Math.min(48, Math.max(12, max + 3));
    });

    const colsXml = `<cols>${colWidths
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
      .join('')}</cols>`;

    const buildRow = (cells: readonly unknown[], rIdx: number, isHeader: boolean) => {
      const cellsXml = cells
        .map((val, cIdx) => {
          const ref = `${colLetter(cIdx)}${rIdx}`;
          const styleAttr = isHeader ? ' s="1"' : ' s="0"';
          if (!isHeader && typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
          }
          const str = val === null || val === undefined ? '' : String(val);
          const safeStr = /^[=+\-@\t\r]/.test(str) && !isHeader ? `'${str}` : str;
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${xmlEsc(safeStr.slice(0, 32000))}</t></is></c>`;
        })
        .join('');
      return `<row r="${rIdx}">${cellsXml}</row>`;
    };

    const rowsXml = [
      buildRow(sheet.headers, 1, true),
      ...sheet.rows.map((r, i) => buildRow(r, i + 2, false)),
    ].join('');

    files[`xl/worksheets/sheet${idx + 1}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
        colsXml +
        `<sheetData>${rowsXml}</sheetData>` +
        `</worksheet>`
    );
  });

  return zipSync(files, { level: 6 });
}

/** Builds a formula-safe UTF-8 BOM CSV byte array so Excel opens Unicode cleanly. */
export function buildUtf8CsvBytes(headers: readonly string[], rows: readonly (readonly unknown[])[]): Uint8Array {
  const body = strToU8(buildSafeCsv(headers, rows));
  const out = new Uint8Array(3 + body.length);
  out[0] = 0xef;
  out[1] = 0xbb;
  out[2] = 0xbf;
  out.set(body, 3);
  return out;
}

/** Builds a multi-file `.zip` archive from UTF-8 strings or binary chunks. */
export function buildZipArchive(entries: Record<string, string | Uint8Array>): Uint8Array {
  const packed: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(entries)) {
    packed[k] = typeof v === 'string' ? strToU8(v) : v;
  }
  return zipSync(packed, { level: 6 });
}

/** Safely converts arbitrary text to WinAnsi-encodable PDF text so `pdf-lib` never throws. */
export function toPdfSafeText(raw: unknown, fallback = '—'): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const replaced = str
    .replaceAll('₹', 'INR ')
    .replaceAll('€', 'EUR ')
    .replaceAll('£', 'GBP ')
    .replaceAll('—', '-')
    .replaceAll('–', '-')
    .replaceAll('•', '|')
    .replaceAll('·', '|')
    .replaceAll('✓', 'OK')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
  const trimmed = replaced.replace(/\s+/g, ' ').trim();
  return trimmed || fallback;
}

export interface ReceiptPdfInput {
  receiptNumber: string;
  status: string;
  companyName: string;
  companySlug?: string;
  planName: string;
  billingInterval: string;
  paymentGateway: string;
  transactionRef: string;
  paidAtLabel: string;
  currency: string;
  subtotalLabel: string;
  taxLabel: string;
  totalLabel: string;
  customerEmail?: string;
  isManualVerified?: boolean;
}

/** Generates a branded BizVoxa `%PDF-1.4` Payment Receipt binary. */
export async function buildBrandedPdfReceipt(input: ReceiptPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`BizVoxa Payment Receipt ${input.receiptNumber}`);
  doc.setAuthor('BizVoxa');
  doc.setSubject('Verified Subscription Payment Receipt');

  const page = doc.addPage([595.28, 841.89]); // A4 portrait
  const { width, height } = page.getSize();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const ink = rgb(0.063, 0.094, 0.157); // #101828
  const teal = rgb(0, 0.42, 0.36); // #006B5C
  const tealBright = rgb(0, 0.749, 0.651); // #00BFA6
  const blue = rgb(0.31, 0.49, 1); // #4F7DFF
  const muted = rgb(0.4, 0.44, 0.52); // #667085
  const border = rgb(0.894, 0.914, 0.941); // #E4E9F0
  const softBg = rgb(0.969, 0.976, 0.988); // #F7F9FC
  const greenBg = rgb(0.902, 0.957, 0.933); // #E6F4EE

  // Header brand band
  page.drawRectangle({ x: 0, y: height - 118, width, height: 118, color: ink });
  page.drawRectangle({ x: 0, y: height - 124, width: width * 0.65, height: 6, color: tealBright });
  page.drawRectangle({ x: width * 0.65, y: height - 124, width: width * 0.35, height: 6, color: blue });

  page.drawText('BizVoxa', { x: 44, y: height - 56, size: 26, font: fontBold, color: rgb(1, 1, 1) });
  page.drawText('Complete Business Solution Platform', { x: 44, y: height - 74, size: 10, font, color: rgb(0.75, 0.82, 0.9) });
  page.drawText('Titwala, Kalyan, Mumbai, Maharashtra, India - 421605', { x: 44, y: height - 92, size: 8.5, font, color: rgb(0.7, 0.77, 0.86) });
  page.drawText('Support@BizVoxa.Top  |  +91 7542908913  |  +91 7320085578', { x: 44, y: height - 105, size: 8.5, font, color: rgb(0.7, 0.77, 0.86) });

  // Receipt title + Verified badge on right
  page.drawText('PAYMENT RECEIPT', { x: width - 190, y: height - 52, size: 13, font: fontBold, color: rgb(1, 1, 1) });
  page.drawText(toPdfSafeText(input.receiptNumber), { x: width - 190, y: height - 70, size: 10, font, color: tealBright });

  const statusText = input.isManualVerified ? 'VERIFIED (MANUAL)' : 'PAID & VERIFIED';
  page.drawRectangle({ x: width - 190, y: height - 98, width: 146, height: 22, color: greenBg });
  page.drawText(statusText, { x: width - 180, y: height - 90, size: 9, font: fontBold, color: teal });

  // Summary card
  let y = height - 165;
  page.drawRectangle({ x: 44, y: y - 58, width: width - 88, height: 68, color: softBg, borderColor: border, borderWidth: 1 });
  page.drawText('BILLED TO', { x: 60, y: y - 10, size: 8, font: fontBold, color: muted });
  page.drawText(toPdfSafeText(input.companyName).slice(0, 48), { x: 60, y: y - 28, size: 13, font: fontBold, color: ink });
  if (input.customerEmail || input.companySlug) {
    page.drawText(
      toPdfSafeText([input.companySlug, input.customerEmail].filter(Boolean).join('  |  ')).slice(0, 72),
      { x: 60, y: y - 44, size: 9, font, color: muted }
    );
  }
  page.drawText('TOTAL PAID', { x: width - 190, y: y - 10, size: 8, font: fontBold, color: muted });
  page.drawText(toPdfSafeText(input.totalLabel), { x: width - 190, y: y - 34, size: 18, font: fontBold, color: teal });

  // Details Table
  y -= 96;
  page.drawText('Transaction & Subscription Details', { x: 44, y, size: 11, font: fontBold, color: ink });
  y -= 14;
  page.drawLine({ start: { x: 44, y }, end: { x: width - 44, y }, thickness: 1, color: border });

  const detailRows: Array<[string, string]> = [
    ['Receipt / Invoice Number', input.receiptNumber],
    ['Payment Status', input.status.toUpperCase()],
    ['Subscription Plan', `${input.planName} (${input.billingInterval})`],
    ['Payment Gateway / Method', input.paymentGateway],
    ['Transaction / UTR Reference', input.transactionRef],
    ['Payment Date & Time', input.paidAtLabel],
    ['Currency', input.currency.toUpperCase()],
    ['Subtotal', input.subtotalLabel],
    ['Applicable Taxes (GST / Tax)', input.taxLabel],
  ];

  for (const [label, val] of detailRows) {
    y -= 28;
    page.drawText(toPdfSafeText(label), { x: 48, y, size: 10, font, color: muted });
    const safeVal = toPdfSafeText(val).slice(0, 56);
    const valW = fontBold.widthOfTextAtSize(safeVal, 10);
    page.drawText(safeVal, { x: width - 48 - valW, y, size: 10, font: fontBold, color: ink });
    page.drawLine({ start: { x: 44, y: y - 9 }, end: { x: width - 44, y: y - 9 }, thickness: 0.6, color: border });
  }

  // Grand Total Highlight Box
  y -= 52;
  page.drawRectangle({ x: 44, y: y - 8, width: width - 88, height: 38, color: greenBg, borderColor: teal, borderWidth: 1 });
  page.drawText('TOTAL AMOUNT PAID', { x: 60, y: y + 6, size: 11, font: fontBold, color: teal });
  const totSafe = toPdfSafeText(input.totalLabel);
  const totW = fontBold.widthOfTextAtSize(totSafe, 14);
  page.drawText(totSafe, { x: width - 60 - totW, y: y + 5, size: 14, font: fontBold, color: teal });

  // Compliance / Pass-through note & footer
  y -= 56;
  page.drawText('Important Disclosure', { x: 44, y, size: 9, font: fontBold, color: ink });
  y -= 14;
  page.drawText(
    'Pass-through third-party costs (Meta WhatsApp messaging fees, BYOK AI usage, and payment-gateway transaction charges)',
    { x: 44, y, size: 8.5, font, color: muted }
  );
  y -= 12;
  page.drawText(
    'are billed separately by each respective provider. This receipt confirms verified receipt of your BizVoxa subscription payment.',
    { x: 44, y, size: 8.5, font, color: muted }
  );

  page.drawLine({ start: { x: 44, y: 66 }, end: { x: width - 44, y: 66 }, thickness: 0.8, color: border });
  page.drawText(
    'BizVoxa | System-generated verified receipt — no signature required. For billing inquiries: Support@BizVoxa.Top',
    { x: 44, y: 48, size: 8, font, color: muted }
  );

  return doc.save();
}

/** Generic landscape A4 branded PDF table report via `pdf-lib` (reused across Contacts, Staff, Bookings & Commerce). */
export async function buildTablePdfReport(params: {
  title: string;
  companyName: string;
  rowCountLabel?: string;
  filterSummary?: string;
  summaryLine?: string;
  generatedAtLabel: string;
  headers: readonly string[];
  rows: readonly (readonly unknown[])[];
  emptyText?: string;
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(toPdfSafeText(`${params.title} — ${params.companyName}`));
  doc.setAuthor('BizVoxa');

  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 841.89; // A4 landscape
  const pageHeight = 595.28;
  const marginX = 32;
  const usableWidth = pageWidth - marginX * 2;
  const colCount = Math.max(1, params.headers.length);
  const colWidth = usableWidth / colCount;
  const rowHeight = 20;

  const ink = rgb(0.063, 0.094, 0.157);
  const teal = rgb(0, 0.42, 0.36);
  const muted = rgb(0.4, 0.44, 0.52);
  const border = rgb(0.894, 0.914, 0.941);
  const stripe = rgb(0.969, 0.976, 0.988);
  const softBg = rgb(0.902, 0.957, 0.933);

  const fitText = (text: string, maxW: number, f: typeof font, size: number) => {
    const safe = toPdfSafeText(text, '');
    if (f.widthOfTextAtSize(safe, size) <= maxW) return safe;
    let out = safe;
    while (out.length > 1 && f.widthOfTextAtSize(`${out}...`, size) > maxW) {
      out = out.slice(0, -1);
    }
    return `${out}...`;
  };

  let page = doc.addPage([pageWidth, pageHeight]);
  let pageNum = 1;
  let y = 0;

  const drawHeader = (isFirstPage: boolean) => {
    page.drawRectangle({ x: 0, y: pageHeight - 62, width: pageWidth, height: 62, color: ink });
    page.drawRectangle({ x: 0, y: pageHeight - 65, width: pageWidth, height: 3, color: teal });
    page.drawText(toPdfSafeText(params.title).slice(0, 68), { x: marginX, y: pageHeight - 30, size: 15, font: fontBold, color: rgb(1, 1, 1) });
    const countLabel = params.rowCountLabel ?? `${params.rows.length} rows`;
    page.drawText(
      toPdfSafeText(`${params.companyName}  |  ${countLabel}  |  ${params.generatedAtLabel}`).slice(0, 120),
      { x: marginX, y: pageHeight - 48, size: 8.5, font, color: rgb(0.75, 0.82, 0.9) }
    );
    if (params.filterSummary) {
      const fSafe = fitText(params.filterSummary, 340, font, 8);
      const fw = font.widthOfTextAtSize(fSafe, 8);
      page.drawText(fSafe, { x: pageWidth - marginX - fw, y: pageHeight - 48, size: 8, font, color: rgb(0.75, 0.82, 0.9) });
    }

    y = pageHeight - 84;
    if (isFirstPage && params.summaryLine) {
      page.drawRectangle({ x: marginX, y: y - 8, width: usableWidth, height: 22, color: softBg });
      page.drawText(fitText(params.summaryLine, usableWidth - 16, fontBold, 8), {
        x: marginX + 8,
        y,
        size: 8,
        font: fontBold,
        color: teal,
      });
      y -= 30;
    }

    page.drawRectangle({ x: marginX, y: y - 4, width: usableWidth, height: 22, color: teal });
    params.headers.forEach((h, i) => {
      page.drawText(fitText(h, colWidth - 8, fontBold, 7.8), {
        x: marginX + i * colWidth + 4,
        y: y + 3,
        size: 7.8,
        font: fontBold,
        color: rgb(1, 1, 1),
      });
    });
    y -= 24;
  };

  const drawFooter = () => {
    page.drawLine({ start: { x: marginX, y: 28 }, end: { x: pageWidth - marginX, y: 28 }, thickness: 0.6, color: border });
    page.drawText('Support@BizVoxa.Top  |  Titwala, Kalyan, Mumbai, Maharashtra, India - 421605', { x: marginX, y: 15, size: 7.5, font, color: muted });
    page.drawText(`Page ${pageNum}`, { x: pageWidth - marginX - 36, y: 15, size: 7.5, font, color: muted });
  };

  drawHeader(true);
  if (params.rows.length === 0) {
    page.drawText(toPdfSafeText(params.emptyText ?? 'No matching records found for the selected filters.'), {
      x: marginX + 6,
      y: y - 8,
      size: 9,
      font,
      color: muted,
    });
  } else {
    params.rows.forEach((row, rIdx) => {
      if (y < 48) {
        drawFooter();
        page = doc.addPage([pageWidth, pageHeight]);
        pageNum += 1;
        drawHeader(false);
      }
      if (rIdx % 2 === 1) {
        page.drawRectangle({ x: marginX, y: y - 4, width: usableWidth, height: rowHeight, color: stripe });
      }
      row.forEach((cell, cIdx) => {
        page.drawText(fitText(cell === null || cell === undefined ? '' : String(cell), colWidth - 8, font, 7.3), {
          x: marginX + cIdx * colWidth + 4,
          y: y + 2,
          size: 7.3,
          font,
          color: ink,
        });
      });
      page.drawLine({ start: { x: marginX, y: y - 4 }, end: { x: pageWidth - marginX, y: y - 4 }, thickness: 0.4, color: border });
      y -= rowHeight;
    });
  }
  drawFooter();

  return doc.save();
}

/** Generates a landscape A4 branded PDF Contacts Export Report via `buildTablePdfReport`. */
export async function buildContactsPdfReport(params: {
  companyName: string;
  filterSummary: string;
  generatedAtLabel: string;
  headers: readonly string[];
  rows: readonly (readonly unknown[])[];
}): Promise<Uint8Array> {
  return buildTablePdfReport({
    title: 'BizVoxa Contacts Export',
    companyName: params.companyName,
    rowCountLabel: `${params.rows.length} contacts`,
    filterSummary: params.filterSummary,
    generatedAtLabel: params.generatedAtLabel,
    headers: params.headers,
    rows: params.rows,
    emptyText: 'No matching contacts found for the selected filters.',
  });
}
