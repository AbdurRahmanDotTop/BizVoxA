'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  Settings2,
  ShieldCheck,
  Upload,
  Webhook,
} from 'lucide-react';
import {
  parsePayGlocalFilename,
  type PayGlocalEncryptionMode,
  type PayGlocalWebhookMode,
} from '@/lib/payments/payglocal';

export interface PayGlocalFormState {
  merchantId: string;
  keyId: string;
  privateKeyPem: string;
  encryptionMode: PayGlocalEncryptionMode;
  publicKeyId: string;
  payglocalPublicKeyPem: string;
  webhookMode: PayGlocalWebhookMode;
  webhookPublicKeyPem: string;
  webhookSecret: string;
  webhookKeyExpiresAt: string;
  defaultCountry: string;
}

export const EMPTY_PAYGLOCAL_FORM: PayGlocalFormState = {
  merchantId: '',
  keyId: '',
  privateKeyPem: '',
  encryptionMode: 'jws_only',
  publicKeyId: '',
  payglocalPublicKeyPem: '',
  webhookMode: 'auto',
  webhookPublicKeyPem: '',
  webhookSecret: '',
  webhookKeyExpiresAt: '',
  defaultCountry: 'IND',
};

export function hydratePayGlocalForm(publicConfig: Record<string, unknown> | undefined): PayGlocalFormState {
  const cfg = publicConfig ?? {};
  return {
    merchantId: typeof cfg.merchantId === 'string' ? cfg.merchantId : '',
    keyId: typeof cfg.keyId === 'string' ? cfg.keyId : '',
    privateKeyPem: '', // Write-only encrypted secret — never returned from API
    encryptionMode: cfg.encryptionMode === 'jwe_and_jws' ? 'jwe_and_jws' : 'jws_only',
    publicKeyId: typeof cfg.publicKeyId === 'string' ? cfg.publicKeyId : '',
    payglocalPublicKeyPem: typeof cfg.payglocalPublicKeyPem === 'string' ? cfg.payglocalPublicKeyPem : '',
    webhookMode: cfg.webhookMode === 'jws' || cfg.webhookMode === 'hmac' ? cfg.webhookMode : 'auto',
    webhookPublicKeyPem: typeof cfg.webhookPublicKeyPem === 'string' ? cfg.webhookPublicKeyPem : '',
    webhookSecret: '', // Write-only encrypted secret — never returned from API
    webhookKeyExpiresAt: typeof cfg.webhookKeyExpiresAt === 'string' ? cfg.webhookKeyExpiresAt : '',
    defaultCountry: typeof cfg.defaultCountry === 'string' && cfg.defaultCountry.trim() ? cfg.defaultCountry : 'IND',
  };
}

export function buildPayGlocalPublicConfig(form: PayGlocalFormState): Record<string, unknown> {
  const out: Record<string, unknown> = {
    merchantId: form.merchantId.trim(),
    keyId: form.keyId.trim(),
    encryptionMode: form.encryptionMode,
    webhookMode: form.webhookMode,
    defaultCountry: (form.defaultCountry.trim() || 'IND').toUpperCase(),
  };
  if (form.publicKeyId.trim()) out.publicKeyId = form.publicKeyId.trim();
  if (form.payglocalPublicKeyPem.trim()) out.payglocalPublicKeyPem = form.payglocalPublicKeyPem.trim();
  if (form.webhookPublicKeyPem.trim()) out.webhookPublicKeyPem = form.webhookPublicKeyPem.trim();
  if (form.webhookKeyExpiresAt.trim()) out.webhookKeyExpiresAt = form.webhookKeyExpiresAt.trim();
  return out;
}

/**
 * Reusable structured PayGlocal configuration sections grounded strictly in
 * official PayGlocal GCC docs (`https://payglocal.in/docs/getting-started/dashboard-and-key-management`).
 * Used by BOTH Platform Gateways (System A) and Tenant Gateways (System B) — zero duplication!
 */
export function PayGlocalConfigFields({
  value,
  onChange,
  environment,
  isEditing,
  webhookUrl,
  onCopiedWebhook,
}: {
  value: PayGlocalFormState;
  onChange: (next: PayGlocalFormState) => void;
  environment: 'sandbox' | 'live';
  isEditing: boolean;
  webhookUrl?: string | null;
  onCopiedWebhook?: () => void;
}) {
  const [showHmac, setShowHmac] = useState(false);
  const [uploadNote, setUploadNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [renderNowMs] = useState(() => Date.now());

  const midEqualsKid =
    Boolean(value.merchantId.trim()) &&
    Boolean(value.keyId.trim()) &&
    value.merchantId.trim().toLowerCase() === value.keyId.trim().toLowerCase();

  const privateKeyLooksPublic =
    Boolean(value.privateKeyPem.trim()) &&
    /PUBLIC KEY|BEGIN CERTIFICATE/i.test(value.privateKeyPem) &&
    !/PRIVATE KEY/i.test(value.privateKeyPem);

  const privateKeyShort =
    Boolean(value.privateKeyPem.trim()) &&
    (!value.privateKeyPem.includes('BEGIN') || !value.privateKeyPem.includes('PRIVATE KEY'));

  const webhookExpiryStatus = (() => {
    if (!value.webhookKeyExpiresAt) return null;
    const ms = Date.parse(value.webhookKeyExpiresAt);
    if (!Number.isFinite(ms)) return null;
    const days = Math.floor((ms - renderNowMs) / 86_400_000);
    if (days < 0) return { tone: 'err' as const, label: `Expired on ${value.webhookKeyExpiresAt} (${Math.abs(days)}d ago) — rotate key in PayGlocal GCC.` };
    if (days <= 30) return { tone: 'warn' as const, label: `Expires in ${days} day(s) (${value.webhookKeyExpiresAt}).` };
    return { tone: 'ok' as const, label: `Valid until ${value.webhookKeyExpiresAt}.` };
  })();

  function update(patch: Partial<PayGlocalFormState>) {
    onChange({ ...value, ...patch });
  }

  function handleLocalPemFile(
    file: File | undefined,
    target: 'merchant_private' | 'payglocal_cert' | 'webhook_public'
  ) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result.trim() : '';
      const parsed = parsePayGlocalFilename(file.name);
      if (target === 'merchant_private') {
        const patch: Partial<PayGlocalFormState> = { privateKeyPem: content };
        if (parsed.kind === 'merchant_private') {
          if (parsed.keyId) patch.keyId = parsed.keyId;
          if (parsed.merchantId) patch.merchantId = parsed.merchantId;
          setUploadNote({
            tone: 'ok',
            text: `Loaded "${file.name}" — auto-filled Private Key ID (${parsed.keyId}) & Merchant ID (${parsed.merchantId}). Read locally in your browser.`,
          });
        } else {
          setUploadNote({
            tone: 'ok',
            text: `Loaded "${file.name}" into Merchant RS256 Private Key. Read locally in your browser.`,
          });
        }
        update(patch);
      } else if (target === 'payglocal_cert') {
        const patch: Partial<PayGlocalFormState> = { payglocalPublicKeyPem: content };
        if (parsed.kind === 'payglocal_cert' && parsed.publicKeyId) {
          patch.publicKeyId = parsed.publicKeyId;
          setUploadNote({
            tone: 'ok',
            text: `Loaded PayGlocal certificate "${file.name}" — auto-filled Public Certificate KID (${parsed.publicKeyId}).`,
          });
        } else {
          setUploadNote({ tone: 'ok', text: `Loaded PayGlocal certificate "${file.name}".` });
        }
        update(patch);
      } else {
        update({ webhookPublicKeyPem: content });
        setUploadNote({ tone: 'ok', text: `Loaded Webhook JWS Public Key "${file.name}".` });
      }
    };
    reader.onerror = () => {
      setUploadNote({ tone: 'warn', text: `Could not read file "${file.name}". You can paste the PEM text manually.` });
    };
    reader.readAsText(file);
  }

  return (
    <div className="md:col-span-2 lg:col-span-3 space-y-4">
      {/* Quick Official Docs & Dashboard Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#4F7DFF]/25 bg-[#EEF3FF]/60 px-3.5 py-2.5 text-xs text-[#101828] dark:border-[#4F7DFF]/40 dark:bg-[#172554]/30 dark:text-[#DBEAFE]">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 shrink-0 text-[#4F7DFF]" aria-hidden="true" />
          <span>
            <strong>{environment === 'live' ? 'Production / Live' : 'Sandbox / UAT'} API Host:</strong>{' '}
            <code className="font-mono">{environment === 'live' ? 'https://api.payglocal.in' : 'https://api.uat.payglocal.in'}</code>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <a
            href={environment === 'live' ? 'https://dashboard.payglocal.in/hub/key-management-system' : 'https://gcc.uat.payglocal.in'}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-[#006B5C] underline-offset-2 hover:underline dark:text-[#00BFA6]"
          >
            Open PayGlocal GCC ({environment === 'live' ? 'Live' : 'UAT'})
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <a
            href="https://payglocal.in/docs/getting-started/dashboard-and-key-management"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-[#1D4ED8] underline-offset-2 hover:underline dark:text-[#93C5FD]"
          >
            Official Docs
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      </div>

      {uploadNote && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
            uploadNote.tone === 'ok'
              ? 'border-[#006B5C]/35 bg-[#E6F4EE] text-[#00382E]'
              : 'border-amber-500/40 bg-amber-500/15 text-amber-950'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{uploadNote.text}</span>
        </div>
      )}

      {/* Section 1: Merchant Information */}
      <fieldset className="space-y-3 rounded-lg border border-border bg-muted/15 p-4">
        <legend className="flex items-center gap-1.5 px-1 text-xs font-bold text-foreground">
          <Building2 className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
          1. Merchant Information
        </legend>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs font-medium">
            Merchant ID (MID) <span className="text-[#BA1A1A]">*</span>
            <input
              required
              value={value.merchantId}
              onChange={(e) => update({ merchantId: e.target.value })}
              autoComplete="off"
              placeholder="e.g. ptplabdurrah9915"
              className="mt-1 min-h-[38px] w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
            />
            <span className="mt-1 block text-[11px] font-normal text-muted-foreground">
              Where to find: PayGlocal GCC → Profile Icon → My Account → <strong>TID Details</strong> (also the part after <code className="font-mono">_</code> in your downloaded <code className="font-mono">{'<KID>_<MID>.pem'}</code> filename).
            </span>
          </label>
          <label className="text-xs font-medium">
            Default Billing Country (ISO-3, Optional)
            <input
              maxLength={3}
              value={value.defaultCountry}
              onChange={(e) => update({ defaultCountry: e.target.value.toUpperCase().replace(/[^A-Z]/g, '') })}
              placeholder="IND"
              className="mt-1 min-h-[38px] w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs uppercase"
            />
            <span className="mt-1 block text-[11px] font-normal text-muted-foreground">
              3-letter ISO country code sent in PayCollect <code className="font-mono">billingData.addressCountry</code> (default: <code className="font-mono">IND</code>).
            </span>
          </label>
        </div>
      </fieldset>

      {/* Section 2: API Credentials & Merchant RSA Authentication */}
      <fieldset className="space-y-3 rounded-lg border border-border bg-muted/15 p-4">
        <legend className="flex items-center gap-1.5 px-1 text-xs font-bold text-foreground">
          <KeyRound className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
          2. API Credentials &amp; Merchant RSA Key (Required for Signing Requests)
        </legend>
        <p className="text-[11px] text-muted-foreground">
          In PayGlocal GCC, go to <strong>Configure → Key Management System → RSA keys</strong>. Never mix Sandbox (UAT) and Production (Live) keys.
        </p>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs font-medium">
            Private Key ID (KID — from RSA keys tab) <span className="text-[#BA1A1A]">*</span>
            <input
              required
              value={value.keyId}
              onChange={(e) => update({ keyId: e.target.value })}
              autoComplete="off"
              placeholder="e.g. kId-cTwVPjp5l2c3xHo3"
              className={`mt-1 min-h-[38px] w-full rounded-md border bg-background px-3 py-2 font-mono text-xs ${
                midEqualsKid ? 'border-[#BA1A1A]' : 'border-border'
              }`}
            />
            <span className="mt-1 block text-[11px] font-normal text-muted-foreground">
              Copy the <strong>Active</strong> Key ID from the <strong>RSA keys</strong> table (starts with <code className="font-mono">kId-...</code>) — <strong>NOT</strong> your Merchant ID.
            </span>
            {midEqualsKid && (
              <span className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-[#BA1A1A]">
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                Key ID matches Merchant ID — copy the actual Key ID from the RSA keys tab!
              </span>
            )}
          </label>

          <div className="flex flex-col justify-between rounded-md border border-dashed border-border bg-background p-3">
            <div>
              <p className="text-xs font-semibold text-foreground">Quick Auto-Fill from Downloaded `.pem` File</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Upload <code className="font-mono">{'<KID>_<MID>.pem'}</code> to auto-fill KID, MID &amp; private key locally in your browser before encrypting to BizVoxa.
              </p>
            </div>
            <label className="mt-2 inline-flex min-h-[36px] cursor-pointer items-center justify-center gap-1.5 rounded-md border border-[#006B5C]/40 bg-[#E6F4EE]/70 px-3 py-1.5 text-xs font-semibold text-[#00473D] hover:bg-[#D4EBE2]">
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Select Merchant Private Key (.pem)
              <input
                type="file"
                accept=".pem,.key,.txt"
                className="sr-only"
                onChange={(e) => handleLocalPemFile(e.target.files?.[0], 'merchant_private')}
              />
            </label>
          </div>
        </div>

        <label className="block text-xs font-medium">
          Merchant RS256 Private Key (PEM — encrypted with AES-256-GCM) {isEditing ? '(leave blank to keep current)' : <span className="text-[#BA1A1A]">*</span>}
          <textarea
            rows={4}
            required={!isEditing}
            value={value.privateKeyPem}
            onChange={(e) => update({ privateKeyPem: e.target.value })}
            placeholder={'-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEF...\n-----END PRIVATE KEY-----'}
            className={`mt-1 w-full rounded-md border bg-background p-2.5 font-mono text-[11px] ${
              privateKeyLooksPublic || privateKeyShort ? 'border-[#BA1A1A]' : 'border-border'
            }`}
          />
          {privateKeyLooksPublic && (
            <span className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-[#BA1A1A]">
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              This looks like a public key/certificate — paste your private key here and put PayGlocal&apos;s certificate in Section 3 below.
            </span>
          )}
          {!privateKeyLooksPublic && privateKeyShort && (
            <span className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-[#BA1A1A]">
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              Private Key must include the full PEM block starting with &quot;-----BEGIN PRIVATE KEY-----&quot;.
            </span>
          )}
          <span className="mt-1 block text-[11px] font-normal text-muted-foreground">
            PayGlocal shows this key only once when clicking <strong>+ Generate RSA key</strong>. It is write-only in BizVoxa and never exposed back to the browser or logs.
          </span>
        </label>
      </fieldset>

      {/* Section 3: Message-Level Payload Encryption (PayGlocal Certificate) */}
      <fieldset className="space-y-3 rounded-lg border border-border bg-muted/15 p-4">
        <legend className="flex items-center gap-1.5 px-1 text-xs font-bold text-foreground">
          <Lock className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
          3. Message-Level Encryption — PayGlocal Certificate (Optional / Required for JWE Accounts)
        </legend>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs font-medium">
            Request Encryption Mode
            <select
              value={value.encryptionMode}
              onChange={(e) => update({ encryptionMode: e.target.value as PayGlocalEncryptionMode })}
              className="mt-1 min-h-[38px] w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
            >
              <option value="jws_only">JWS Signed Only (x-gl-enc: false — standard PayCollect)</option>
              <option value="jwe_and_jws">JWE Encrypted + JWS Signed (x-gl-enc: true — uses PayGlocal certificate)</option>
            </select>
            <span className="mt-1 block text-[11px] font-normal text-muted-foreground">
              Choose <strong>JWE + JWS</strong> if your PayGlocal MID enforces message-level encryption (<code className="font-mono">RSA-OAEP-256</code> + <code className="font-mono">A128CBC-HS256</code>).
            </span>
          </label>
          <label className="text-xs font-medium">
            PayGlocal Public Certificate KID (Optional)
            <input
              value={value.publicKeyId}
              onChange={(e) => update({ publicKeyId: e.target.value })}
              autoComplete="off"
              placeholder="Prefix before _glocal.cert (if present)"
              className="mt-1 min-h-[38px] w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
            />
            <span className="mt-1 block text-[11px] font-normal text-muted-foreground">
              Auto-filled if your downloaded file is named <code className="font-mono">{'<kid>_glocal.cert'}</code>.
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium">
            PayGlocal Public Certificate (<code className="font-mono">RSA_PUBCERT</code> PEM){value.encryptionMode === 'jwe_and_jws' ? ' *' : ' — optional'}
          </span>
          <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-semibold hover:bg-muted">
            <Upload className="h-3 w-3" aria-hidden="true" />
            Upload .cert / .pem
            <input
              type="file"
              accept=".cert,.cer,.crt,.pem,.txt"
              className="sr-only"
              onChange={(e) => handleLocalPemFile(e.target.files?.[0], 'payglocal_cert')}
            />
          </label>
        </div>
        <textarea
          rows={3}
          required={value.encryptionMode === 'jwe_and_jws'}
          value={value.payglocalPublicKeyPem}
          onChange={(e) => update({ payglocalPublicKeyPem: e.target.value })}
          placeholder={'-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'}
          aria-label="PayGlocal Public Certificate PEM"
          className="w-full rounded-md border border-border bg-background p-2.5 font-mono text-[11px]"
        />
        <p className="text-[11px] text-muted-foreground">
          Download from GCC → <strong>Configure → Key Management System → PayGlocal certificate</strong> → <strong>Download</strong>. Public certificate only (safe to update anytime).
        </p>
      </fieldset>

      {/* Section 4: Webhook & Security Verification */}
      <fieldset className="space-y-3 rounded-lg border border-border bg-muted/15 p-4">
        <legend className="flex items-center gap-1.5 px-1 text-xs font-bold text-foreground">
          <Webhook className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
          4. Webhook &amp; Security Verification Settings
        </legend>

        {webhookUrl && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs">
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-semibold uppercase text-muted-foreground">Register This HTTPS Webhook URL in PayGlocal</p>
              <p className="truncate font-mono text-[11px] text-foreground">{webhookUrl}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(webhookUrl);
                onCopiedWebhook?.();
              }}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-semibold hover:bg-muted"
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              Copy URL
            </button>
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs font-medium">
            Webhook Verification Mode
            <select
              value={value.webhookMode}
              onChange={(e) => update({ webhookMode: e.target.value as PayGlocalWebhookMode })}
              className="mt-1 min-h-[38px] w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
            >
              <option value="auto">Auto-detect (JWS Public Key or HMAC Secret)</option>
              <option value="jws">Webhook JWS Public Key only (x-gl-webhook-token)</option>
              <option value="hmac">HMAC-SHA256 Secret only (x-gl-digest)</option>
            </select>
          </label>
          <label className="text-xs font-medium">
            Webhook JWS Key Expiry Date (Optional Reminder)
            <input
              type="date"
              value={value.webhookKeyExpiresAt}
              onChange={(e) => update({ webhookKeyExpiresAt: e.target.value })}
              className="mt-1 min-h-[38px] w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
            />
            {webhookExpiryStatus && (
              <span
                className={`mt-1 block text-[11px] font-semibold ${
                  webhookExpiryStatus.tone === 'err'
                    ? 'text-[#BA1A1A]'
                    : webhookExpiryStatus.tone === 'warn'
                      ? 'text-amber-800 dark:text-amber-300'
                      : 'text-[#006B5C]'
                }`}
              >
                {webhookExpiryStatus.label}
              </span>
            )}
          </label>
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium">
              Webhook JWS Public Key (<code className="font-mono">WEBHOOK_RSA_JWS</code> PEM){value.webhookMode === 'jws' ? ' *' : ' — recommended'}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-semibold hover:bg-muted">
              <Upload className="h-3 w-3" aria-hidden="true" />
              Upload Public Key (.pem)
              <input
                type="file"
                accept=".pem,.cert,.crt,.txt"
                className="sr-only"
                onChange={(e) => handleLocalPemFile(e.target.files?.[0], 'webhook_public')}
              />
            </label>
          </div>
          <textarea
            rows={3}
            required={value.webhookMode === 'jws'}
            value={value.webhookPublicKeyPem}
            onChange={(e) => update({ webhookPublicKeyPem: e.target.value })}
            placeholder={'-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----'}
            aria-label="PayGlocal Webhook JWS Public Key PEM"
            className="w-full rounded-md border border-border bg-background p-2.5 font-mono text-[11px]"
          />
          <p className="text-[11px] text-muted-foreground">
            Download from GCC → <strong>Configure → Key Management System → Webhook JWS keys</strong> → <strong>Download public key</strong>. Check the <strong>Date of expiry</strong> column!
          </p>
        </div>

        <label className="block text-xs font-medium">
          Webhook HMAC Secret (<code className="font-mono">x-gl-digest</code> — encrypted){value.webhookMode === 'hmac' && !isEditing ? ' *' : ' — optional if using JWS key'}
          <div className="relative mt-1">
            <input
              type={showHmac ? 'text' : 'password'}
              required={value.webhookMode === 'hmac' && !isEditing}
              value={value.webhookSecret}
              onChange={(e) => update({ webhookSecret: e.target.value })}
              autoComplete="new-password"
              placeholder={isEditing ? 'Leave blank to keep existing secret' : 'Shared HMAC secret (only if PayGlocal enabled HMAC webhooks)'}
              className="min-h-[38px] w-full rounded-md border border-border bg-background py-2 pr-10 pl-3 font-mono text-xs"
            />
            <button
              type="button"
              onClick={() => setShowHmac((v) => !v)}
              aria-label={showHmac ? 'Hide HMAC secret' : 'Show HMAC secret'}
              className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground hover:text-foreground"
            >
              {showHmac ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
          </div>
        </label>
      </fieldset>

      {/* Section 5: Security Guardrails Summary */}
      <div className="flex items-start gap-2 rounded-lg border border-[#006B5C]/25 bg-[#E6F4EE]/55 px-3.5 py-2.5 text-[11px] text-[#00382E] dark:bg-[#009F88]/10 dark:text-[#A7F3D0]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#006B5C]" aria-hidden="true" />
        <p>
          <strong>Safety Gate:</strong> BizVoxa validates all required fields before enabling PayGlocal on checkout. Saving incomplete/invalid credentials keeps the gateway <strong>Disabled</strong> until fixed and verified via <strong>Test</strong>. Payments are marked Paid only after verified webhook signature + independent PayGlocal Status API check.
        </p>
      </div>
    </div>
  );
}

/** Collapsible 8-step non-technical PayGlocal Setup & Troubleshooting Guide embedded in Admin Panel. */
export function PayGlocalSetupGuide() {
  const [open, setOpen] = useState(false);

  return (
    <section className="rounded-xl border border-border bg-card">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-muted/30"
      >
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
          <span className="text-sm font-bold text-foreground">
            PayGlocal Step-by-Step Setup &amp; Troubleshooting Guide (Official GCC Dashboard)
          </span>
        </div>
        {open ? <ChevronUp className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />}
      </button>

      {open && (
        <div className="space-y-4 border-t border-border px-5 py-4 text-xs leading-relaxed text-muted-foreground">
          <ol className="list-decimal space-y-2 pl-5 text-foreground">
            <li>
              <strong>Access PayGlocal GCC Dashboard:</strong> Use{' '}
              <a href="https://gcc.uat.payglocal.in" target="_blank" rel="noopener noreferrer" className="font-semibold text-[#006B5C] underline">
                gcc.uat.payglocal.in
              </a>{' '}
              for <strong>Sandbox / UAT</strong> testing and{' '}
              <a href="https://dashboard.payglocal.in/hub/key-management-system" target="_blank" rel="noopener noreferrer" className="font-semibold text-[#006B5C] underline">
                dashboard.payglocal.in
              </a>{' '}
              for <strong>Production / Live</strong>. Never mix credentials between UAT and Live.
            </li>
            <li>
              <strong>Find Your Merchant ID (MID):</strong> Click your profile icon (bottom-left/top-right) → <strong>My Account</strong> → <strong>TID Details</strong> and copy your <strong>MID</strong> (e.g., <code className="font-mono">ptplabdurrah9915</code>).
            </li>
            <li>
              <strong>Generate / Locate Your Merchant RSA Key &amp; Key ID (KID):</strong> Open <strong>Configure → Key Management System → RSA keys</strong>. Click <strong>+ Generate RSA key</strong> (download once — PayGlocal never stores private keys!). The filename is <code className="font-mono">{'<KID>_<MID>.pem'}</code>. Upload it via <em>Select Merchant Private Key (.pem)</em> in BizVoxa to auto-fill <strong>KID</strong> (e.g., <code className="font-mono">kId-cTwVPjp5l2c3xHo3</code>), <strong>MID</strong>, and the PEM private key.
            </li>
            <li>
              <strong>Download PayGlocal Public Certificate (only if JWE encryption is enabled on your MID):</strong> Open the <strong>PayGlocal certificate</strong> tab → click <strong>Download</strong> on the active <code className="font-mono">RSA_PUBCERT</code> row → switch Encryption Mode to <strong>JWE Encrypted + JWS Signed</strong> and upload the file.
            </li>
            <li>
              <strong>Configure Webhook Verification:</strong> Open the <strong>Webhook JWS keys</strong> tab → verify the key is <strong>Active and not expired</strong> → click <strong>Download public key</strong> → upload it into BizVoxa Section 4 (and optionally enter the expiry date for alerts). If PayGlocal enabled HMAC webhooks for your account, enter your <code className="font-mono">x-gl-digest</code> HMAC Secret instead.
            </li>
            <li>
              <strong>Register Your HTTPS Webhook URL:</strong> Save the gateway in BizVoxa, then click <strong>Copy URL</strong> from the gateways table and provide it to PayGlocal Dashboard / your PayGlocal account manager.
            </li>
            <li>
              <strong>Verify with Sandbox / Test Button:</strong> First complete all fields with UAT keys in <strong>Sandbox</strong> mode and click <strong>Test</strong> in the table. Expect <code className="font-mono">Operational</code> or <code className="font-mono">Connected</code>. Only valid gateways can be enabled on checkout.
            </li>
            <li>
              <strong>Switch to Production / Live:</strong> Create a separate <strong>Live Mode</strong> connection with your Production MID, Production RSA Key, Production PayGlocal Certificate, and Production Webhook JWS Public Key, click <strong>Test</strong>, and run one small live payment test before making it the default gateway.
            </li>
          </ol>

          <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3.5">
            <h4 className="flex items-center gap-1.5 text-xs font-bold text-foreground">
              <Settings2 className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
              Common Error Troubleshooting
            </h4>
            <ul className="space-y-1.5 text-[11px]">
              <li><strong>&quot;Key ID matches Merchant ID&quot;:</strong> You pasted your MID into both boxes. Copy the active <code className="font-mono">kId-...</code> value from the <strong>RSA keys</strong> tab.</li>
              <li><strong>&quot;Private Key must start with -----BEGIN PRIVATE KEY-----&quot;:</strong> Do not enter a short password or API key. Upload the full <code className="font-mono">.pem</code> file downloaded from <strong>RSA keys</strong>.</li>
              <li><strong>Webhook JWS key expired:</strong> Check the <strong>Date of expiry</strong> column in PayGlocal → <strong>Webhook JWS keys</strong>. If past today&apos;s date, contact PayGlocal support to rotate/re-issue an active webhook signing key.</li>
              <li><strong>HTTP 401 / 403 on Test:</strong> Confirm (a) UAT keys are in Sandbox and Live keys are in Live, (b) the RSA key status is <strong>Active</strong> (not Revoked), and (c) MID matches the account that generated the key.</li>
              <li><strong>Checkout fails when encryption enabled:</strong> Switch Encryption Mode to <strong>JWE Encrypted + JWS Signed</strong> and upload the active <strong>PayGlocal certificate</strong> (<code className="font-mono">RSA_PUBCERT</code>).</li>
            </ul>
          </div>

          <p className="text-[11px]">
            Official reference:{' '}
            <a
              href="https://payglocal.in/docs/getting-started/dashboard-and-key-management"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-[#006B5C] underline"
            >
              https://payglocal.in/docs/getting-started/dashboard-and-key-management
            </a>
          </p>
        </div>
      )}
    </section>
  );
}
