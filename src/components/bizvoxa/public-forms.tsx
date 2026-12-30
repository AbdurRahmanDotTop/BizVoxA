'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { CheckCircle2, AlertCircle } from 'lucide-react';

export function ContactForm() {
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success' | 'error'>('idle');
  const [feedback, setFeedback] = useState('');

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus('submitting');
    setFeedback('');
    const fd = new FormData(e.currentTarget);
    const payload = {
      name: String(fd.get('name') ?? ''),
      email: String(fd.get('email') ?? ''),
      phone: String(fd.get('phone') ?? ''),
      company: String(fd.get('company') ?? ''),
      message: String(fd.get('message') ?? ''),
      consent: fd.get('consent') === 'on',
      website: String(fd.get('website') ?? ''),
    };
    const res = await fetch('/api/public/contact', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { error?: string; message?: string; referenceId?: string };
    if (!res.ok) {
      setStatus('error');
      setFeedback(data.error ?? 'Could not submit your inquiry.');
      return;
    }
    setStatus('success');
    setFeedback(`${data.message ?? 'Received.'} Ref: ${data.referenceId ?? ''}`);
    e.currentTarget.reset();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-border bg-card p-6">
      <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="contact-name" className="block text-sm font-semibold text-[#101828]">Full name *</label>
          <input id="contact-name" name="name" required minLength={2} className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
        </div>
        <div>
          <label htmlFor="contact-email" className="block text-sm font-semibold text-[#101828]">Work email *</label>
          <input id="contact-email" name="email" type="email" required className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="contact-phone" className="block text-sm font-semibold text-[#101828]">Phone / WhatsApp</label>
          <input id="contact-phone" name="phone" type="tel" placeholder="+91 98000 00000" className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
        </div>
        <div>
          <label htmlFor="contact-company" className="block text-sm font-semibold text-[#101828]">Business / company</label>
          <input id="contact-company" name="company" className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
        </div>
      </div>
      <div>
        <label htmlFor="contact-message" className="block text-sm font-semibold text-[#101828]">How can we help? *</label>
        <textarea id="contact-message" name="message" required minLength={10} rows={4} className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
      </div>
      <label className="flex items-start gap-2.5 text-xs text-[#475467]">
        <input type="checkbox" name="consent" required className="mt-0.5 h-4 w-4 accent-[#008673]" />
        <span>
          I agree to BizVoxa processing this inquiry under the{' '}
          <Link href="/privacy" className="font-semibold text-[#008673] underline">Privacy Policy</Link> (DPDP consent).
        </span>
      </label>

      {feedback && (
        <div
          role={status === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2 rounded-lg border p-3 text-xs font-medium ${
            status === 'error'
              ? 'border-[#BA1A1A]/30 bg-[#FFEDEA] text-[#410002]'
              : 'border-[#008673]/30 bg-[#E6F4EE] text-[#00382E]'
          }`}
        >
          {status === 'error' ? <AlertCircle className="h-4 w-4 shrink-0" /> : <CheckCircle2 className="h-4 w-4 shrink-0" />}
          <span>{feedback}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={status === 'submitting'}
        className="w-full rounded-lg bg-[#008673] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#006F60] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#008673] sm:w-auto"
      >
        {status === 'submitting' ? 'Sending...' : 'Send inquiry'}
      </button>
    </form>
  );
}

export function BookDemoForm() {
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success' | 'error'>('idle');
  const [feedback, setFeedback] = useState('');

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus('submitting');
    setFeedback('');
    const fd = new FormData(e.currentTarget);
    const payload = {
      name: String(fd.get('name') ?? ''),
      email: String(fd.get('email') ?? ''),
      phone: String(fd.get('phone') ?? ''),
      company: String(fd.get('company') ?? ''),
      teamSize: String(fd.get('teamSize') ?? '1-5'),
      preferredDate: String(fd.get('preferredDate') ?? ''),
      preferredSlot: String(fd.get('preferredSlot') ?? ''),
      timezone: String(fd.get('timezone') ?? 'Asia/Kolkata'),
      focus: String(fd.get('focus') ?? ''),
      consent: fd.get('consent') === 'on',
      website: String(fd.get('website') ?? ''),
    };
    const res = await fetch('/api/public/book-demo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { error?: string; message?: string; referenceId?: string };
    if (!res.ok) {
      setStatus('error');
      setFeedback(data.error ?? 'Could not request demo.');
      return;
    }
    setStatus('success');
    setFeedback(`${data.message ?? 'Requested.'} Ref: ${data.referenceId ?? ''}`);
    e.currentTarget.reset();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-border bg-card p-6">
      <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="demo-name" className="block text-sm font-semibold text-[#101828]">Full name *</label>
          <input id="demo-name" name="name" required className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
        </div>
        <div>
          <label htmlFor="demo-email" className="block text-sm font-semibold text-[#101828]">Work email *</label>
          <input id="demo-email" name="email" type="email" required className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="demo-phone" className="block text-sm font-semibold text-[#101828]">WhatsApp / Phone *</label>
          <input id="demo-phone" name="phone" type="tel" required placeholder="+91 98000 00000" className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
        </div>
        <div>
          <label htmlFor="demo-company" className="block text-sm font-semibold text-[#101828]">Company *</label>
          <input id="demo-company" name="company" required className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="demo-date" className="block text-sm font-semibold text-[#101828]">Preferred date *</label>
          <input id="demo-date" name="preferredDate" type="date" required className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]" />
        </div>
        <div>
          <label htmlFor="demo-slot" className="block text-sm font-semibold text-[#101828]">Preferred time *</label>
          <select id="demo-slot" name="preferredSlot" required className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]">
            <option value="11:00 AM">11:00 AM</option>
            <option value="02:00 PM">02:00 PM</option>
            <option value="04:30 PM">04:30 PM</option>
          </select>
        </div>
        <div>
          <label htmlFor="demo-tz" className="block text-sm font-semibold text-[#101828]">Timezone *</label>
          <select id="demo-tz" name="timezone" defaultValue="Asia/Kolkata" className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]">
            <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
            <option value="Asia/Dubai">Asia/Dubai (GST)</option>
            <option value="Europe/London">Europe/London (GMT/BST)</option>
            <option value="America/New_York">America/New_York (ET)</option>
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="demo-team" className="block text-sm font-semibold text-[#101828]">Team size</label>
        <select id="demo-team" name="teamSize" defaultValue="1-5" className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]">
          <option value="1-5">1–5 people</option>
          <option value="6-20">6–20 people</option>
          <option value="21-100">21–100 people</option>
          <option value="100+">100+ people</option>
        </select>
      </div>
      <label className="flex items-start gap-2.5 text-xs text-[#475467]">
        <input type="checkbox" name="consent" required className="mt-0.5 h-4 w-4 accent-[#008673]" />
        <span>
          I consent to BizVoxa contacting me about this demo request under the{' '}
          <Link href="/privacy" className="font-semibold text-[#008673] underline">Privacy Policy</Link>.
        </span>
      </label>

      {feedback && (
        <div
          role={status === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2 rounded-lg border p-3 text-xs font-medium ${
            status === 'error'
              ? 'border-[#BA1A1A]/30 bg-[#FFEDEA] text-[#410002]'
              : 'border-[#008673]/30 bg-[#E6F4EE] text-[#00382E]'
          }`}
        >
          {status === 'error' ? <AlertCircle className="h-4 w-4 shrink-0" /> : <CheckCircle2 className="h-4 w-4 shrink-0" />}
          <span>{feedback}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={status === 'submitting'}
        className="w-full rounded-lg bg-[#008673] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#006F60] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#008673] sm:w-auto"
      >
        {status === 'submitting' ? 'Submitting...' : 'Request Demo Slot'}
      </button>
    </form>
  );
}
