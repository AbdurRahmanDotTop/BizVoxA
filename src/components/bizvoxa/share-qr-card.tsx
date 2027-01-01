'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  MessageCircle,
  QrCode,
  Share2,
} from 'lucide-react';
import { buildWhatsAppShareUrl } from '@/lib/booking/share';

export function ShareQrCard({
  url,
  title,
  subtitle,
  shareText,
  filenameSlug = 'bizvoxa-form',
  openLabel = 'Open Form',
}: {
  url: string;
  title: string;
  subtitle?: string;
  shareText?: string;
  filenameSlug?: string;
  openLabel?: string;
}) {
  const [qrPngUrl, setQrPngUrl] = useState('');
  const [qrSvgText, setQrSvgText] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    Promise.all([
      QRCode.toDataURL(url, {
        width: 512,
        margin: 2,
        color: { dark: '#101828', light: '#FFFFFF' },
        errorCorrectionLevel: 'M',
      }),
      QRCode.toString(url, {
        type: 'svg',
        margin: 2,
        color: { dark: '#101828', light: '#FFFFFF' },
        errorCorrectionLevel: 'M',
      }),
    ])
      .then(([png, svg]) => {
        if (!cancelled) {
          setQrPngUrl(png);
          setQrSvgText(svg);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrPngUrl('');
          setQrSvgText('');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored gracefully
    }
  }

  async function handleNativeShare() {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title,
          text: shareText ?? title,
          url,
        });
      } catch {
        // User dismissed share sheet
      }
    } else {
      await handleCopy();
    }
  }

  function downloadQr(ext: 'png' | 'svg') {
    if (ext === 'png' && qrPngUrl) {
      const a = document.createElement('a');
      a.href = qrPngUrl;
      a.download = `${filenameSlug}-qr.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } else if (ext === 'svg' && qrSvgText) {
      const blob = new Blob([qrSvgText], { type: 'image/svg+xml;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${filenameSlug}-qr.svg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    }
  }

  const waHref = buildWhatsAppShareUrl({
    message: shareText ? `${shareText}\n${url}` : `${title}\n${url}`,
  });

  return (
    <div className="flex flex-col gap-5 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
      <div className="min-w-0 flex-1 space-y-3">
        <div>
          <h4 className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Link2 className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            {title}
          </h4>
          {subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>}
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={url}>
            {url}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-semibold text-foreground hover:bg-muted"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
            {copied ? 'Copied!' : 'Copy URL'}
          </button>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-semibold text-foreground hover:bg-muted"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            {openLabel}
          </a>
          <button
            type="button"
            onClick={() => void handleNativeShare()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-semibold text-foreground hover:bg-muted"
          >
            <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
            Share
          </button>
          <a
            href={waHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md bg-[#006B5C] px-3 text-xs font-semibold text-white hover:bg-[#00584B]"
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
            WhatsApp
          </a>
        </div>
      </div>

      <div className="flex shrink-0 flex-col items-center gap-2 rounded-xl border border-border bg-white p-3 text-[#101828]">
        {qrPngUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={qrPngUrl}
            alt={`QR code for ${title}`}
            width={132}
            height={132}
            className="h-32 w-32 rounded"
          />
        ) : (
          <div className="flex h-32 w-32 items-center justify-center rounded bg-muted text-muted-foreground">
            <QrCode className="h-10 w-10" aria-hidden="true" />
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!qrPngUrl}
            onClick={() => downloadQr('png')}
            className="inline-flex items-center gap-1 rounded border border-[#E4E9F0] px-2.5 py-1 text-[11px] font-semibold text-[#101828] hover:bg-[#F7F9FC] disabled:opacity-50"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            PNG
          </button>
          <button
            type="button"
            disabled={!qrSvgText}
            onClick={() => downloadQr('svg')}
            className="inline-flex items-center gap-1 rounded border border-[#E4E9F0] px-2.5 py-1 text-[11px] font-semibold text-[#101828] hover:bg-[#F7F9FC] disabled:opacity-50"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            SVG
          </button>
        </div>
      </div>
    </div>
  );
}
