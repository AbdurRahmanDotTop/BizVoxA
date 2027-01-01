'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import QRCode from 'qrcode';
import {
  BarChart3,
  CalendarDays,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Layers,
  Link2,
  Loader2,
  MessageCircle,
  MessageSquareText,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Settings2,
  Trash2,
  Users,
} from 'lucide-react';
import {
  BookingActionPopup,
  BookingRescheduleModal,
  GoogleCalendarCard,
  StaffManagementCard,
  WorkingHoursAndHolidaysGrid,
  type ActionPopupState,
  type GoogleCalendarStatus,
  type HolidayRow,
  type ScheduleRuleRow,
  type StaffRow,
} from '@/components/bizvoxa/booking-schedule-panels';
import { canTransitionBooking, type BookingStatus } from '@/lib/booking/engine';
import { StatusBadge } from '@/components/bizvoxa/status-badge';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { fromMinorUnits, toMinorUnits } from '@/lib/currency/global';
import {
  DEFAULT_BOOKING_PAGE_CONFIG,
  buildBookingConfirmationMessage,
  buildBookingLinkMessage,
  buildWhatsAppShareUrl,
  type BookingKind,
  type BookingPageConfig,
} from '@/lib/booking/share';
import { BookingsAnalyticsDashboard } from '@/components/bizvoxa/bookings-analytics-dashboard';
import {
  AdminFeedbackBanner,
  AdminModal,
  ConfirmActionBar,
  readApiJson,
  useAdminAction,
} from '@/components/bizvoxa/super-admin/admin-ui';

interface ServiceRow {
  id: string;
  name: string;
  description?: string;
  price_minor: number;
  currency: string;
  duration_minutes: number;
  payment_mode: string;
  booking_kind?: BookingKind;
  meeting_type: string;
  is_active?: boolean;
  assignedResourceIds?: string[];
  assignedStaffIds?: string[];
}

interface ResourceRow {
  id: string;
  name: string;
  kind: string;
  capacity: number;
  is_active: boolean;
}

interface BookingRow {
  id: string;
  service_id?: string;
  service_name?: string;
  booking_kind?: BookingKind;
  meeting_type?: string;
  resource_id?: string | null;
  resource_name?: string | null;
  staff_id?: string | null;
  staff_name?: string | null;
  customer_name: string;
  customer_phone_e164: string;
  customer_email?: string | null;
  starts_at: string;
  status: string;
  price_minor: number;
  currency: string;
  calendar_sync_status?: string;
  calendar_sync_error?: string | null;
}

interface BookingSettingsPayload {
  tenantId: string;
  tenantName: string;
  slug: string;
  bookingUrl: string;
  timezone: string;
  waConnected: boolean;
  whatsappNumber: string;
  waBookingUrls: { general: string; appointment: string; meeting: string };
  config: BookingPageConfig;
}

export function BookingsConsole() {
  const { currencies, defaultCurrency, selectedCurrency, formatMinor } = useGlobalConfig();
  const [services, setServices] = useState<ServiceRow[]>([]);
  const [resources, setResources] = useState<ResourceRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [bookings, setBookings] = useState<BookingRow[]>([]);
  const [rules, setRules] = useState<ScheduleRuleRow[]>([]);
  const [holidays, setHolidays] = useState<HolidayRow[]>([]);
  const [scheduleTz, setScheduleTz] = useState('Asia/Kolkata');
  const [gcalStatus, setGcalStatus] = useState<GoogleCalendarStatus | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<BookingRow | null>(null);
  const [settingsMeta, setSettingsMeta] = useState<BookingSettingsPayload | null>(null);
  const [pageConfig, setPageConfig] = useState<BookingPageConfig>(DEFAULT_BOOKING_PAGE_CONFIG);
  const [qrPngUrl, setQrPngUrl] = useState<string>('');
  const [qrSvgText, setQrSvgText] = useState<string>('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'manage' | 'dashboard'>('manage');
  const [kindFilter, setKindFilter] = useState<'all' | BookingKind>('all');

  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction: baseRunAction } = useAdminAction();
  const [actionPopup, setActionPopup] = useState<ActionPopupState | null>(null);

  const runAction = useCallback(
    async <T,>(
      key: string,
      loadingText: string,
      fn: () => Promise<T>,
      successText?: string | ((result: T) => string)
    ): Promise<T | null> => {
      setActionPopup({
        phase: 'processing',
        title: 'Processing Action...',
        message: loadingText,
      });
      let capturedError: string | null = null;
      const result = await baseRunAction(
        key,
        loadingText,
        async () => {
          try {
            return await fn();
          } catch (err) {
            capturedError = err instanceof Error ? err.message : 'Request failed. Please try again.';
            throw err;
          }
        },
        successText
      );
      if (result === null) {
        setActionPopup({
          phase: 'error',
          title: 'Action Failed',
          message: capturedError ?? 'Something went wrong. Please retry.',
        });
      } else {
        const msg =
          typeof successText === 'function'
            ? successText(result)
            : successText ?? 'Action completed successfully.';
        setActionPopup({
          phase: 'success',
          title: 'Success',
          message: msg,
        });
      }
      return result;
    },
    [baseRunAction]
  );

  // Create Service state
  const [serviceName, setServiceName] = useState('');
  const [serviceDesc, setServiceDesc] = useState('');
  const [serviceKind, setServiceKind] = useState<BookingKind>('appointment');
  const [serviceMode, setServiceMode] = useState('in_person');
  const [servicePrice, setServicePrice] = useState('500');
  const [serviceCurrency, setServiceCurrency] = useState(selectedCurrency || defaultCurrency);
  const [serviceDuration, setServiceDuration] = useState('30');
  const [servicePaymentMode, setServicePaymentMode] = useState('none');
  const [serviceResIds, setServiceResIds] = useState<string[]>([]);
  const [serviceStaffIds, setServiceStaffIds] = useState<string[]>([]);

  // Create / Edit / Delete Booking & Meeting state
  const [newBkOpen, setNewBkOpen] = useState(false);
  const [nbServiceId, setNbServiceId] = useState('');
  const [nbResourceId, setNbResourceId] = useState('');
  const [nbStaffId, setNbStaffId] = useState('');
  const [nbStartLocal, setNbStartLocal] = useState('');
  const [nbCustName, setNbCustName] = useState('');
  const [nbCustPhone, setNbCustPhone] = useState('');
  const [nbCustEmail, setNbCustEmail] = useState('');
  const [nbNotes, setNbNotes] = useState('');
  const [editBkTarget, setEditBkTarget] = useState<BookingRow | null>(null);
  const [ebName, setEbName] = useState('');
  const [ebPhone, setEbPhone] = useState('');
  const [ebEmail, setEbEmail] = useState('');
  const [ebNotes, setEbNotes] = useState('');
  const [delBkTarget, setDelBkTarget] = useState<BookingRow | null>(null);

  // Edit / Delete Service modal state
  const [editSvc, setEditSvc] = useState<ServiceRow | null>(null);
  const [editSvcName, setEditSvcName] = useState('');
  const [editSvcDesc, setEditSvcDesc] = useState('');
  const [editSvcKind, setEditSvcKind] = useState<BookingKind>('appointment');
  const [editSvcMode, setEditSvcMode] = useState('in_person');
  const [editSvcPrice, setEditSvcPrice] = useState('0');
  const [editSvcCurrency, setEditSvcCurrency] = useState('INR');
  const [editSvcDuration, setEditSvcDuration] = useState('30');
  const [editSvcActive, setEditSvcActive] = useState(true);
  const [editSvcResIds, setEditSvcResIds] = useState<string[]>([]);
  const [editSvcStaffIds, setEditSvcStaffIds] = useState<string[]>([]);
  const [confirmDeleteSvc, setConfirmDeleteSvc] = useState<ServiceRow | null>(null);

  // Resource state
  const [resourceName, setResourceName] = useState('');
  const [resourceKind, setResourceKind] = useState('seat');
  const [resourceCapacity, setResourceCapacity] = useState('1');
  const [confirmDeleteRes, setConfirmDeleteRes] = useState<ResourceRow | null>(null);

  // Flows validator state
  const [flowJsonInput, setFlowJsonInput] = useState(
    JSON.stringify(
      {
        version: '3.0',
        screens: [
          {
            id: 'SERVICES',
            title: 'Choose Service',
            terminal: true,
            layout: { type: 'SingleColumnLayout', children: [{ type: 'TextHeading', text: 'Book Appointment or Meeting' }] },
          },
        ],
      },
      null,
      2
    )
  );
  const [flowResult, setFlowResult] = useState<{ valid: boolean; errors: string[] } | null>(null);

  const generateQrForUrl = useCallback(async (url: string) => {
    try {
      const [png, svg] = await Promise.all([
        QRCode.toDataURL(url, {
          width: 480,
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
      ]);
      setQrPngUrl(png);
      setQrSvgText(svg);
    } catch {
      setQrPngUrl('');
      setQrSvgText('');
    }
  }, []);

  const fetchAll = useCallback(async () => {
    const [sRes, rRes, stfRes, bRes, schRes, setRes, gcalRes] = await Promise.all([
      fetch('/api/v1/services', { cache: 'no-store' }),
      fetch('/api/v1/resources', { cache: 'no-store' }),
      fetch('/api/v1/staff', { cache: 'no-store' }),
      fetch('/api/v1/bookings', { cache: 'no-store' }),
      fetch('/api/v1/booking-schedules', { cache: 'no-store' }),
      fetch('/api/v1/booking-settings', { cache: 'no-store' }),
      fetch('/api/v1/booking-calendar', { cache: 'no-store' }),
    ]);
    if (sRes.ok) setServices(((await sRes.json()) as { data?: ServiceRow[] }).data ?? []);
    if (rRes.ok) setResources(((await rRes.json()) as { data?: ResourceRow[] }).data ?? []);
    if (stfRes.ok) setStaff(((await stfRes.json()) as { data?: StaffRow[] }).data ?? []);
    if (bRes.ok) setBookings(((await bRes.json()) as { data?: BookingRow[] }).data ?? []);
    if (schRes.ok) {
      const sch = (await schRes.json()) as { rules?: ScheduleRuleRow[]; holidays?: HolidayRow[]; timeZone?: string };
      setRules(sch.rules ?? []);
      setHolidays(sch.holidays ?? []);
      if (sch.timeZone) setScheduleTz(sch.timeZone);
    }
    if (setRes.ok) {
      const meta = (await setRes.json()) as BookingSettingsPayload;
      setSettingsMeta(meta);
      setPageConfig(meta.config);
      void generateQrForUrl(meta.bookingUrl);
    }
    if (gcalRes.ok) {
      setGcalStatus((await gcalRes.json()) as GoogleCalendarStatus);
    }
    if (!sRes.ok && !rRes.ok && !bRes.ok && !setRes.ok) {
      setFeedback({ tone: 'err', text: 'Booking API returned an error. Ensure your workspace has active booking access.' });
    }
  }, [generateQrForUrl, setFeedback]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        await fetchAll();
        if (!cancelled && typeof window !== 'undefined') {
          const gcalParam = new URLSearchParams(window.location.search).get('gcal');
          const reason = new URLSearchParams(window.location.search).get('reason');
          if (gcalParam === 'connected') setFeedback({ tone: 'ok', text: 'Google Calendar connected successfully.' });
          else if (gcalParam === 'not_configured') {
            setFeedback({ tone: 'err', text: 'Google OAuth credentials (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) are not configured on the server yet.' });
          } else if (gcalParam === 'error') {
            setFeedback({ tone: 'err', text: `Google Calendar connection error: ${reason ?? 'cancelled'}` });
          }
        }
      } catch {
        if (!cancelled) setFeedback({ tone: 'err', text: 'Unable to reach booking API endpoints.' });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [fetchAll, setFeedback]);

  async function handleCopyLink(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ tone: 'ok', text: `${label} copied to clipboard.` });
    } catch {
      setFeedback({ tone: 'err', text: `Could not copy ${label}. Select and copy manually.` });
    }
  }

  function downloadQr(kind: 'png' | 'svg') {
    const slug = settingsMeta?.slug ?? 'bizvoxa';
    if (kind === 'png' && qrPngUrl) {
      const a = document.createElement('a');
      a.href = qrPngUrl;
      a.download = `BizVoxa-Booking-QR-${slug}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setFeedback({ tone: 'ok', text: 'Downloaded booking QR code (PNG).' });
    } else if (kind === 'svg' && qrSvgText) {
      const blob = new Blob([qrSvgText], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `BizVoxa-Booking-QR-${slug}.svg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback({ tone: 'ok', text: 'Downloaded booking QR code (SVG).' });
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'booking:settings',
      'Saving booking page & WhatsApp settings...',
      async () => {
        const res = await fetch('/api/v1/booking-settings', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(pageConfig),
        });
        await readApiJson(res, 'Could not save booking settings');
        await fetchAll();
        return true;
      },
      'Booking page settings saved & synced to your public booking link.'
    );
    if (ok) setSettingsOpen(false);
  }

  async function handleCreateService(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'svc:create',
      `Creating ${serviceKind} "${serviceName}"...`,
      async () => {
        const res = await fetch('/api/v1/services', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: serviceName,
            description: serviceDesc,
            bookingKind: serviceKind,
            meetingType: serviceMode,
            priceMinor: Math.max(0, toMinorUnits(servicePrice || '0', serviceCurrency, currencies)),
            currency: serviceCurrency,
            durationMinutes: Number(serviceDuration || '30'),
            paymentMode: servicePaymentMode,
            assignedResourceIds: serviceResIds,
            assignedStaffIds: serviceStaffIds,
          }),
        });
        await readApiJson(res, 'Could not create service');
        await fetchAll();
        return true;
      },
      `${serviceKind === 'meeting' ? 'Meeting' : 'Appointment'} "${serviceName}" created.`
    );
    if (ok) {
      setServiceName('');
      setServiceDesc('');
      setServiceResIds([]);
      setServiceStaffIds([]);
    }
  }

  function openEditService(s: ServiceRow) {
    setEditSvc(s);
    setEditSvcName(s.name);
    setEditSvcDesc(s.description ?? '');
    setEditSvcKind(s.booking_kind ?? 'appointment');
    setEditSvcMode(s.meeting_type ?? 'in_person');
    setEditSvcPrice(String(fromMinorUnits(s.price_minor, s.currency, currencies)));
    setEditSvcCurrency(s.currency);
    setEditSvcDuration(String(s.duration_minutes));
    setEditSvcActive(s.is_active !== false);
    setEditSvcResIds(s.assignedResourceIds ?? []);
    setEditSvcStaffIds(s.assignedStaffIds ?? []);
  }

  async function handleUpdateService(e: React.FormEvent) {
    e.preventDefault();
    if (!editSvc) return;
    const ok = await runAction(
      `svc:edit:${editSvc.id}`,
      `Updating "${editSvcName}"...`,
      async () => {
        const res = await fetch(`/api/v1/services/${editSvc.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: editSvcName,
            description: editSvcDesc,
            bookingKind: editSvcKind,
            meetingType: editSvcMode,
            priceMinor: Math.max(0, toMinorUnits(editSvcPrice || '0', editSvcCurrency, currencies)),
            currency: editSvcCurrency,
            durationMinutes: Number(editSvcDuration || '30'),
            isActive: editSvcActive,
            assignedResourceIds: editSvcResIds,
            assignedStaffIds: editSvcStaffIds,
          }),
        });
        await readApiJson(res, 'Could not update service');
        await fetchAll();
        return true;
      },
      `Updated "${editSvcName}".`
    );
    if (ok) setEditSvc(null);
  }

  async function handleDeleteService() {
    if (!confirmDeleteSvc) return;
    const target = confirmDeleteSvc;
    const ok = await runAction(
      `svc:del:${target.id}`,
      `Deleting "${target.name}"...`,
      async () => {
        const res = await fetch(`/api/v1/services/${target.id}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete service');
        await fetchAll();
        return true;
      },
      `"${target.name}" deleted.`
    );
    if (ok) setConfirmDeleteSvc(null);
  }

  async function handleCreateResource(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'res:create',
      `Creating resource "${resourceName}"...`,
      async () => {
        const res = await fetch('/api/v1/resources', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: resourceName,
            kind: resourceKind,
            capacity: Number(resourceCapacity || '1'),
          }),
        });
        await readApiJson(res, 'Could not create resource');
        await fetchAll();
        return true;
      },
      `Resource "${resourceName}" added.`
    );
    if (ok) setResourceName('');
  }

  async function handleDeleteResource() {
    if (!confirmDeleteRes) return;
    const target = confirmDeleteRes;
    const ok = await runAction(
      `res:del:${target.id}`,
      `Deleting "${target.name}"...`,
      async () => {
        const res = await fetch(`/api/v1/resources/${target.id}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete resource');
        await fetchAll();
        return true;
      },
      `Resource "${target.name}" deleted.`
    );
    if (ok) setConfirmDeleteRes(null);
  }

  async function handleTransition(booking: BookingRow, toStatus: BookingStatus) {
    const verb =
      toStatus === 'confirmed'
        ? { prog: 'Confirming', done: 'Confirmed' }
        : toStatus === 'checked_in'
          ? { prog: 'Checking in', done: 'Checked in' }
          : toStatus === 'completed'
            ? { prog: 'Completing', done: 'Completed' }
            : toStatus === 'cancelled'
              ? { prog: 'Cancelling', done: 'Cancelled' }
              : { prog: 'Updating', done: toStatus };

    setActionPopup({
      phase: 'processing',
      title: `${verb.prog} Booking...`,
      message: `${verb.prog} ${booking.customer_name}'s booking and updating status...`,
    });

    let capturedError: string | null = null;
    let deliveryDetails: string[] = [];
    const result = await baseRunAction(
      `bk:${booking.id}:${toStatus}`,
      `${verb.prog} ${booking.customer_name}...`,
      async () => {
        try {
          const res = await fetch(`/api/v1/bookings/${booking.id}/transition`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ toStatus }),
          });
          const body = (await readApiJson(res, 'Status update rejected')) as {
            notifications?: { email?: string; whatsapp?: string };
            calendarSync?: { status?: string };
          };
          const details: string[] = [`Status: ${toStatus.replace('_', ' ')}`];
          if (body.notifications?.email) details.push(`Email: ${body.notifications.email}`);
          if (body.notifications?.whatsapp) details.push(`WhatsApp: ${body.notifications.whatsapp}`);
          if (body.calendarSync?.status && body.calendarSync.status !== 'not_connected') {
            details.push(`GCal: ${body.calendarSync.status}`);
          }
          deliveryDetails = details;
          await fetchAll();
          return true;
        } catch (err) {
          capturedError = err instanceof Error ? err.message : 'Status update failed.';
          throw err;
        }
      },
      `${booking.customer_name}'s booking marked as ${verb.done}.`
    );

    if (result === null) {
      setActionPopup({
        phase: 'error',
        title: `Could Not Update Booking`,
        message: capturedError ?? 'Status transition failed.',
      });
    } else {
      setActionPopup({
        phase: 'success',
        title: `Booking ${verb.done}`,
        message: `${booking.customer_name}'s booking status is now ${verb.done}.`,
        details: deliveryDetails,
      });
    }
  }

  async function handleRescheduleSubmit(payload: {
    startsAtIso: string;
    resourceId: string | null;
    staffId: string | null;
    reason: string;
  }) {
    if (!rescheduleTarget) return;
    const target = rescheduleTarget;
    const ok = await runAction(
      `bk:resched:${target.id}`,
      `Rescheduling ${target.customer_name}...`,
      async () => {
        const res = await fetch(`/api/v1/bookings/${target.id}/reschedule`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        await readApiJson(res, 'Could not reschedule booking');
        await fetchAll();
        return true;
      },
      `Rescheduled ${target.customer_name} & updated availability.`
    );
    if (ok) setRescheduleTarget(null);
  }

  async function handleValidateFlow() {
    setFlowResult(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(flowJsonInput);
    } catch {
      setFlowResult({ valid: false, errors: ['Invalid JSON syntax.'] });
      return;
    }
    const res = await fetch('/api/whatsapp/flows/validate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(parsed),
    });
    const data = (await res.json().catch(() => ({ valid: false, errors: ['Validation request failed.'] }))) as {
      valid: boolean;
      errors?: string[];
    };
    setFlowResult({ valid: Boolean(data.valid), errors: data.errors ?? [] });
  }

  const visibleServices =
    kindFilter === 'all' ? services : services.filter((s) => (s.booking_kind ?? 'appointment') === kindFilter);
  const visibleBookings =
    kindFilter === 'all' ? bookings : bookings.filter((b) => (b.booking_kind ?? 'appointment') === kindFilter);

  const shareBookingLinkWa = settingsMeta
    ? buildWhatsAppShareUrl({
        message: buildBookingLinkMessage({
          businessName: settingsMeta.tenantName,
          bookingUrl: settingsMeta.bookingUrl,
          kind: pageConfig.defaultKind,
        }),
      })
    : '#';

  return (
    <div className="space-y-6 p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Bookings, Meetings &amp; Appointments</h1>
            <StatusBadge status="beta" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage both appointments and meetings, share your unique booking link &amp; QR code, and book directly on WhatsApp — isolated to your company.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
          >
            <Settings2 className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
            Booking Settings
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void runAction('refresh', 'Refreshing bookings & settings...', fetchAll, 'Bookings refreshed.')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {/* Top-Level Mode Switch: Manage & Schedule vs Analytics Dashboard & Reports */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Bookings views">
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'manage'}
          onClick={() => setViewMode('manage')}
          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            viewMode === 'manage' ? 'bg-[#006B5C] text-white' : 'border border-border bg-card text-foreground hover:bg-muted'
          }`}
        >
          <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
          Manage &amp; Schedule ({bookings.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'dashboard'}
          onClick={() => setViewMode('dashboard')}
          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            viewMode === 'dashboard' ? 'bg-[#006B5C] text-white' : 'border border-border bg-card text-foreground hover:bg-muted'
          }`}
        >
          <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
          Dashboard &amp; Reports
        </button>
      </div>

      {viewMode === 'dashboard' ? (
        <BookingsAnalyticsDashboard />
      ) : (
        <>

      {/* Shareable Booking Link, Live QR Code & WhatsApp Integration Card */}
      <section className="rounded-2xl border border-[#006B5C]/25 bg-card p-5 shadow-sm">
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Link2 className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
              <h2 className="text-base font-bold text-foreground">Your Shareable Booking Link, QR Code &amp; WhatsApp Booking</h2>
            </div>
            <p className="text-xs text-muted-foreground">
              Customers can scan the QR code, open your link directly, or message <code className="font-mono font-semibold text-foreground">BOOK</code> / <code className="font-mono font-semibold text-foreground">APPOINTMENT</code> / <code className="font-mono font-semibold text-foreground">MEETING</code> on WhatsApp. Every link &amp; QR code is isolated to <strong>{settingsMeta?.tenantName ?? 'your company'}</strong>.
            </p>

            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background p-2">
              <input
                readOnly
                aria-label="Shareable booking page URL"
                value={settingsMeta?.bookingUrl ?? 'Loading booking link...'}
                className="min-w-0 flex-1 bg-transparent px-2 font-mono text-xs text-foreground outline-none"
              />
              <button
                type="button"
                disabled={!settingsMeta}
                onClick={() => settingsMeta && void handleCopyLink(settingsMeta.bookingUrl, 'Booking link')}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-semibold hover:bg-muted disabled:opacity-50"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />Copy
              </button>
              {settingsMeta && (
                <a
                  href={settingsMeta.bookingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-semibold text-[#006B5C] hover:bg-muted"
                >
                  Open <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              )}
              <a
                href={shareBookingLinkWa}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[34px] items-center gap-1 rounded-md bg-[#006B5C] px-3 text-xs font-semibold text-white hover:bg-[#00584B]"
              >
                <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />Share on WhatsApp
              </a>
            </div>

            {settingsMeta && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                <span className="font-semibold text-muted-foreground">WhatsApp Click-to-Book:</span>
                <a
                  href={settingsMeta.waBookingUrls.appointment}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-full border border-border bg-muted/40 px-2.5 py-1 font-medium text-foreground hover:border-[#006B5C]"
                >
                  WA Appointment link
                </a>
                <a
                  href={settingsMeta.waBookingUrls.meeting}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-full border border-border bg-muted/40 px-2.5 py-1 font-medium text-foreground hover:border-[#006B5C]"
                >
                  WA Meeting link
                </a>
                <span className="text-[11px] text-muted-foreground">
                  {settingsMeta.whatsappNumber
                    ? `Target WA: ${settingsMeta.whatsappNumber}`
                    : 'Set your WhatsApp number in Booking Settings'}
                </span>
              </div>
            )}
          </div>

          {/* Real Scannable QR Code */}
          <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-white p-3 text-[#101828]">
            {qrPngUrl ? (
              <img
                src={qrPngUrl}
                alt={`Booking QR code for ${settingsMeta?.tenantName ?? 'your company'}`}
                width={128}
                height={128}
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
                className="inline-flex items-center gap-1 rounded border border-[#E4E9F0] px-2 py-1 text-[11px] font-semibold text-[#101828] hover:bg-[#F7F9FC] disabled:opacity-50"
              >
                <Download className="h-3 w-3" aria-hidden="true" />PNG
              </button>
              <button
                type="button"
                disabled={!qrSvgText}
                onClick={() => downloadQr('svg')}
                className="inline-flex items-center gap-1 rounded border border-[#E4E9F0] px-2 py-1 text-[11px] font-semibold text-[#101828] hover:bg-[#F7F9FC] disabled:opacity-50"
              >
                <Download className="h-3 w-3" aria-hidden="true" />SVG
              </button>
            </div>
          </div>
        </div>
      </section>

      <div className="flex items-start gap-3 rounded-xl border border-[#006B5C]/25 bg-[#E6F4EE]/60 p-4 text-xs text-[#00382E] dark:bg-[#009F88]/10 dark:text-[#A7F3D0]">
        <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0 text-[#006B5C]" aria-hidden="true" />
        <p>
          <strong>7-Step WhatsApp Chat Booking Active:</strong> Customers send <code className="font-mono font-bold">BOOK</code>, <code className="font-mono font-bold">APPOINTMENT</code>, or <code className="font-mono font-bold">MEETING</code> on WhatsApp.
          The bot filters matching Appointments or Meetings automatically and guides them through <strong>Name → Mobile → Service &amp; Live Price → Date → Time Slot → Seat/Room → Instant Confirmation</strong>.
        </p>
      </div>

      {/* Filter Pills: All / Appointments / Meetings */}
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by booking kind">
        {(['all', 'appointment', 'meeting'] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kindFilter === k}
            onClick={() => setKindFilter(k)}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
              kindFilter === k
                ? 'bg-[#006B5C] text-white'
                : 'border border-border bg-card text-foreground hover:bg-muted'
            }`}
          >
            {k === 'all' ? 'All (Appointments & Meetings)' : k === 'appointment' ? 'Appointments' : 'Meetings'}
          </button>
        ))}
      </div>

      {/* Services & Resources */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Services — Appointments &amp; Meetings ({visibleServices.length})</h2>
          </div>
          <form onSubmit={(e) => void handleCreateService(e)} className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-foreground sm:col-span-2">
              Service / Meeting name *
              <input
                required
                minLength={2}
                value={serviceName}
                onChange={(e) => setServiceName(e.target.value)}
                placeholder="e.g. Dental Consultation or Discovery Call"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground sm:col-span-2">
              Description (shown on public booking page)
              <input
                value={serviceDesc}
                onChange={(e) => setServiceDesc(e.target.value)}
                placeholder="Short summary for customers"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Booking Kind
              <select
                value={serviceKind}
                onChange={(e) => setServiceKind(e.target.value as BookingKind)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="appointment">Appointment</option>
                <option value="meeting">Meeting</option>
              </select>
            </label>
            <label className="text-xs font-medium text-foreground">
              Mode
              <select
                value={serviceMode}
                onChange={(e) => setServiceMode(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="in_person">In-person</option>
                <option value="online">Online video</option>
                <option value="phone">Phone call</option>
                <option value="custom">Custom</option>
              </select>
            </label>
            <label className="text-xs font-medium text-foreground">
              Price ({serviceCurrency})
              <input
                type="number"
                min={0}
                step="0.01"
                value={servicePrice}
                onChange={(e) => setServicePrice(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Currency
              <div className="mt-1">
                <CurrencySelector
                  value={serviceCurrency}
                  onChange={setServiceCurrency}
                  ariaLabel="Service currency"
                  className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground"
                />
              </div>
            </label>
            <label className="text-xs font-medium text-foreground">
              Duration (mins)
              <input
                type="number"
                min={5}
                max={1440}
                value={serviceDuration}
                onChange={(e) => setServiceDuration(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Payment mode
              <select
                value={servicePaymentMode}
                onChange={(e) => setServicePaymentMode(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="none">No payment</option>
                <option value="online_full">Online full prepay</option>
                <option value="deposit_fixed">Fixed deposit</option>
                <option value="deposit_percent">Percent deposit</option>
                <option value="offline_allowed">Offline allowed</option>
                <option value="pay_later">Pay later</option>
              </select>
            </label>
            {(resources.length > 0 || staff.length > 0) && (
              <div className="sm:col-span-2 grid gap-2 rounded-lg border border-border bg-muted/20 p-2.5 sm:grid-cols-2">
                {resources.length > 0 && (
                  <div className="text-[11px]">
                    <p className="mb-1 font-semibold text-foreground">Assign Seats / Rooms <span className="font-normal text-muted-foreground">(empty = all)</span></p>
                    <div className="flex flex-wrap gap-1.5">
                      {resources.map((r) => (
                        <label key={r.id} className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5">
                          <input
                            type="checkbox"
                            checked={serviceResIds.includes(r.id)}
                            onChange={(e) =>
                              setServiceResIds((prev) => (e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id)))
                            }
                          />
                          {r.name}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
                {staff.length > 0 && (
                  <div className="text-[11px]">
                    <p className="mb-1 font-semibold text-foreground">Assign Staff <span className="font-normal text-muted-foreground">(empty = all)</span></p>
                    <div className="flex flex-wrap gap-1.5">
                      {staff.map((st) => (
                        <label key={st.id} className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5">
                          <input
                            type="checkbox"
                            checked={serviceStaffIds.includes(st.id)}
                            onChange={(e) =>
                              setServiceStaffIds((prev) => (e.target.checked ? [...prev, st.id] : prev.filter((id) => id !== st.id)))
                            }
                          />
                          {st.display_name}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={isBusy}
                className="w-full rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
              >
                {busyKey === 'svc:create' ? 'Creating...' : `Add ${serviceKind === 'meeting' ? 'Meeting' : 'Appointment'} Service`}
              </button>
            </div>
          </form>

          {confirmDeleteSvc && (
            <div className="mt-4">
              <ConfirmActionBar
                title={`Delete "${confirmDeleteSvc.name}"?`}
                description="Customers will no longer be able to book this service."
                confirmLabel="Delete"
                busy={busyKey === `svc:del:${confirmDeleteSvc.id}`}
                onConfirm={() => void handleDeleteService()}
                onCancel={() => setConfirmDeleteSvc(null)}
              />
            </div>
          )}

          <ul className="mt-4 divide-y divide-border text-sm">
            {loading ? (
              <li className="py-3 text-muted-foreground">Loading services...</li>
            ) : visibleServices.length === 0 ? (
              <li className="py-3 text-muted-foreground">No services yet. Add an appointment or meeting service above.</li>
            ) : (
              visibleServices.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="font-medium text-foreground">{s.name}</p>
                      <span className="rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-semibold capitalize text-[#00473D]">
                        {s.booking_kind ?? 'appointment'}
                      </span>
                      {s.is_active === false && (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">Inactive</span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {s.duration_minutes} mins · {s.meeting_type.replace('_', ' ')} · {s.payment_mode}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-xs text-foreground">
                      {s.price_minor === 0 ? 'Free' : formatMinor(s.price_minor, s.currency)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Edit service ${s.name}`}
                      onClick={() => openEditService(s)}
                      className="rounded border border-border p-1.5 hover:bg-muted"
                    >
                      <Pencil className="h-3 w-3" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete service ${s.name}`}
                      onClick={() => setConfirmDeleteSvc(s)}
                      className="rounded border border-border p-1.5 text-[#BA1A1A] hover:bg-muted"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))
            )}
          </ul>
        </section>

        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Seats, Rooms &amp; Staff ({resources.length})</h2>
          </div>
          <form onSubmit={(e) => void handleCreateResource(e)} className="mt-4 grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-medium text-foreground sm:col-span-3">
              Resource label
              <input
                required
                value={resourceName}
                onChange={(e) => setResourceName(e.target.value)}
                placeholder="e.g. Room A or Seat 12"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Kind
              <select
                value={resourceKind}
                onChange={(e) => setResourceKind(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="seat">Seat</option>
                <option value="room">Room</option>
                <option value="desk">Desk</option>
                <option value="equipment">Equipment</option>
                <option value="vehicle">Vehicle</option>
                <option value="capacity_pool">Capacity pool</option>
              </select>
            </label>
            <label className="text-xs font-medium text-foreground">
              Capacity
              <input
                type="number"
                min={1}
                max={1000}
                value={resourceCapacity}
                onChange={(e) => setResourceCapacity(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={isBusy}
                className="w-full rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
              >
                Add resource
              </button>
            </div>
          </form>

          {confirmDeleteRes && (
            <div className="mt-4">
              <ConfirmActionBar
                title={`Delete resource "${confirmDeleteRes.name}"?`}
                description="This removes it from future bookings."
                confirmLabel="Delete"
                busy={busyKey === `res:del:${confirmDeleteRes.id}`}
                onConfirm={() => void handleDeleteResource()}
                onCancel={() => setConfirmDeleteRes(null)}
              />
            </div>
          )}

          <ul className="mt-4 divide-y divide-border text-sm">
            {resources.length === 0 ? (
              <li className="py-3 text-muted-foreground">No seats or rooms configured yet.</li>
            ) : (
              resources.map((r) => (
                <li key={r.id} className="flex items-center justify-between py-2.5">
                  <span className="font-medium text-foreground">{r.name}</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-muted-foreground">
                      {r.kind} · cap {r.capacity}
                    </span>
                    <button
                      type="button"
                      aria-label={`Delete resource ${r.name}`}
                      onClick={() => setConfirmDeleteRes(r)}
                      className="rounded border border-border p-1.5 text-[#BA1A1A] hover:bg-muted"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))
            )}
          </ul>
        </section>
      </div>

      {/* Staff Management + Google Calendar Sync */}
      <div className="grid gap-6 lg:grid-cols-2">
        <StaffManagementCard
          staff={staff}
          isBusy={isBusy}
          busyKey={busyKey}
          runAction={runAction}
          onReload={fetchAll}
        />
        <GoogleCalendarCard
          status={gcalStatus}
          isBusy={isBusy}
          busyKey={busyKey}
          runAction={runAction}
          onReload={fetchAll}
        />
      </div>

      {/* Upcoming Bookings Table w/ Email, Resource/Staff, GCal sync, Create/Edit/Delete, Reschedule & WhatsApp */}
      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Upcoming Bookings &amp; Meetings ({visibleBookings.length})</h2>
          </div>
          <button
            type="button"
            disabled={services.length === 0}
            onClick={() => {
              setNbServiceId(services[0]?.id ?? '');
              setNbResourceId('');
              setNbStaffId('');
              setNbStartLocal('');
              setNbCustName('');
              setNbCustPhone('');
              setNbCustEmail('');
              setNbNotes('');
              setNewBkOpen(true);
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            New Appointment / Meeting
          </button>
        </div>
        <div className="mt-3 overflow-x-auto" tabIndex={0} aria-label="Upcoming bookings table">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead className="border-b border-border text-xs uppercase text-muted-foreground">
              <tr>
                <th className="py-2 pr-4">Customer</th>
                <th className="py-2 pr-4">Service / Resource</th>
                <th className="py-2 pr-4">Start (IST)</th>
                <th className="py-2 pr-4">Status / Sync</th>
                <th className="py-2 pr-4">Amount</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {visibleBookings.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-4 text-muted-foreground">
                    No bookings found yet. Bookings created via WhatsApp, your booking link, QR code, or API appear here.
                  </td>
                </tr>
              ) : (
                visibleBookings.map((b) => {
                  const startsLabel =
                    new Date(b.starts_at).toLocaleString('en-IN', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: 'Asia/Kolkata',
                    }) + ' IST';
                  const assignedLabel = [b.resource_name, b.staff_name].filter(Boolean).join(' · ');
                  const waConfirmUrl = buildWhatsAppShareUrl({
                    phone: b.customer_phone_e164,
                    message: buildBookingConfirmationMessage({
                      businessName: settingsMeta?.tenantName,
                      bookingRef: b.id.slice(0, 8).toUpperCase(),
                      customerName: b.customer_name,
                      serviceName: b.service_name ?? 'Booking',
                      bookingKind: b.booking_kind ?? 'appointment',
                      startsAtLabel: startsLabel,
                      status: b.status,
                      amountLabel: b.price_minor === 0 ? 'Free' : formatMinor(b.price_minor, b.currency),
                      customNote: [assignedLabel ? `Assigned: ${assignedLabel}` : null, pageConfig.confirmationMessage].filter(Boolean).join('\n'),
                    }),
                  });
                  return (
                    <tr key={b.id}>
                      <td className="py-2.5 pr-4">
                        <p className="font-medium text-foreground">{b.customer_name}</p>
                        <p className="font-mono text-xs text-muted-foreground">{b.customer_phone_e164}</p>
                        {b.customer_email && <p className="text-[11px] text-muted-foreground">{b.customer_email}</p>}
                      </td>
                      <td className="py-2.5 pr-4">
                        <p className="text-xs font-medium text-foreground">{b.service_name ?? 'Booking'}</p>
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          <span className="inline-flex rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold capitalize text-foreground">
                            {b.booking_kind ?? 'appointment'}
                          </span>
                          {assignedLabel && (
                            <span className="inline-flex rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-semibold text-[#00473D]">
                              {assignedLabel}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs text-foreground">{startsLabel}</td>
                      <td className="py-2.5 pr-4">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${
                            b.status === 'completed'
                              ? 'bg-[#E6F4EE] text-[#00473D]'
                              : b.status === 'confirmed'
                                ? 'bg-[#EBF1FF] text-[#1D4ED8]'
                                : b.status === 'checked_in'
                                  ? 'bg-[#EEF2FF] text-[#3730A3]'
                                  : b.status === 'cancelled' || b.status === 'payment_failed' || b.status === 'no_show'
                                    ? 'bg-[#FFEDE9] text-[#5D1807]'
                                    : b.status === 'hold' || b.status === 'pending_payment'
                                      ? 'bg-[#FEF3C7] text-[#78350F]'
                                      : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {b.status.replace(/_/g, ' ')}
                        </span>
                        {b.calendar_sync_status && b.calendar_sync_status !== 'not_connected' && (
                          <span
                            title={b.calendar_sync_error ?? undefined}
                            className={`mt-1 block w-fit rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              b.calendar_sync_status === 'synced'
                                ? 'bg-[#E6F4EE] text-[#00473D]'
                                : b.calendar_sync_status === 'error'
                                  ? 'bg-[#FFEDE9] text-[#5D1807]'
                                  : 'bg-muted text-muted-foreground'
                            }`}
                          >
                            GCal: {b.calendar_sync_status}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs text-foreground">
                        {b.price_minor === 0 ? 'Free' : formatMinor(b.price_minor, b.currency)}
                      </td>
                      <td className="py-2.5">
                        <div className="flex flex-wrap gap-1.5">
                          <a
                            href={waConfirmUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-[#006B5C]/40 bg-[#E6F4EE] px-2 py-1 text-xs font-semibold text-[#00473D] hover:bg-[#d3ece1]"
                          >
                            <MessageCircle className="h-3 w-3" aria-hidden="true" />WhatsApp
                          </a>
                          {b.status === 'hold' && b.price_minor > 0 && (
                            <Link
                              href={`/payments?tab=overview&purposeType=booking&purposeId=${encodeURIComponent(b.id)}&amount=${encodeURIComponent((b.price_minor / 100).toFixed(2))}&currency=${encodeURIComponent(b.currency)}&name=${encodeURIComponent(b.customer_name)}&phone=${encodeURIComponent(b.customer_phone_e164)}${b.customer_email ? `&email=${encodeURIComponent(b.customer_email)}` : ''}`}
                              className="inline-flex items-center rounded border border-[#006B5C]/40 bg-[#E6F4EE]/60 px-2 py-1 text-xs font-semibold text-[#00473D] hover:bg-[#E6F4EE]"
                            >
                              Collect Payment
                            </Link>
                          )}
                          {!['cancelled', 'expired', 'completed', 'checked_in', 'refunded'].includes(b.status) && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setRescheduleTarget(b)}
                              className="rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-60"
                            >
                              Reschedule
                            </button>
                          )}
                          {b.status !== 'confirmed' && canTransitionBooking(b.status as BookingStatus, 'confirmed') && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleTransition(b, 'confirmed')}
                              className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-60"
                            >
                              {busyKey === `bk:${b.id}:confirmed` && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                              {busyKey === `bk:${b.id}:confirmed` ? 'Confirming...' : 'Confirm'}
                            </button>
                          )}
                          {b.status !== 'checked_in' && canTransitionBooking(b.status as BookingStatus, 'checked_in') && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleTransition(b, 'checked_in')}
                              className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-60"
                            >
                              {busyKey === `bk:${b.id}:checked_in` && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                              {busyKey === `bk:${b.id}:checked_in` ? 'Checking in...' : 'Check in'}
                            </button>
                          )}
                          {b.status !== 'completed' && canTransitionBooking(b.status as BookingStatus, 'completed') && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleTransition(b, 'completed')}
                              className="inline-flex items-center gap-1 rounded bg-[#006B5C] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
                            >
                              {busyKey === `bk:${b.id}:completed` ? (
                                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                              ) : (
                                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              )}
                              {busyKey === `bk:${b.id}:completed` ? 'Completing...' : 'Complete'}
                            </button>
                          )}
                          {b.status !== 'cancelled' && canTransitionBooking(b.status as BookingStatus, 'cancelled') && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleTransition(b, 'cancelled')}
                              className="inline-flex items-center gap-1 rounded border border-[#BA1A1A]/40 px-2 py-1 text-xs text-[#BA1A1A] hover:bg-[#FFEDE9] disabled:opacity-60"
                            >
                              {busyKey === `bk:${b.id}:cancelled` && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                              {busyKey === `bk:${b.id}:cancelled` ? 'Cancelling...' : 'Cancel'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            aria-label={`Edit booking ${b.customer_name}`}
                            onClick={() => {
                              setEditBkTarget(b);
                              setEbName(b.customer_name);
                              setEbPhone(b.customer_phone_e164);
                              setEbEmail(b.customer_email ?? '');
                              setEbNotes('');
                            }}
                            className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-60"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />Edit
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            aria-label={`Delete booking ${b.customer_name}`}
                            onClick={() => setDelBkTarget(b)}
                            className="inline-flex items-center rounded border border-[#BA1A1A]/30 px-2 py-1 text-xs text-[#BA1A1A] hover:bg-[#FFEDE9] disabled:opacity-60"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Mon–Sun Working Hours & Single/Range/Slot Holidays w/ Conflict Detection */}
      <WorkingHoursAndHolidaysGrid
        rules={rules}
        holidays={holidays}
        resources={resources}
        staff={staff}
        timeZone={scheduleTz}
        isBusy={isBusy}
        runAction={runAction}
        onReload={fetchAll}
      />

      <BookingRescheduleModal
        booking={rescheduleTarget}
        tenantSlug={settingsMeta?.slug ?? ''}
        resources={resources}
        staff={staff}
        busy={Boolean(rescheduleTarget && busyKey === `bk:resched:${rescheduleTarget.id}`)}
        onClose={() => setRescheduleTarget(null)}
        onSubmit={handleRescheduleSubmit}
      />

      <BookingActionPopup state={actionPopup} onClose={() => setActionPopup(null)} />

      {/* Meta WhatsApp Flows Validator */}
      <section className="rounded-xl border border-border bg-card p-6">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
          <h2 className="text-base font-bold text-foreground">Meta WhatsApp Flows Validator &amp; Endpoint</h2>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Encrypted RSA-OAEP + AES-128-GCM data-exchange handler lives at{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">/api/whatsapp/flows/data-exchange</code>.
        </p>
        <label className="mt-4 block text-xs font-medium text-foreground">
          Flow JSON payload
          <textarea
            rows={6}
            value={flowJsonInput}
            onChange={(e) => setFlowJsonInput(e.target.value)}
            className="mt-1 w-full rounded-md border border-border bg-background p-3 font-mono text-xs text-foreground"
          />
        </label>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => void handleValidateFlow()} className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#00584B]">
            Validate Flow JSON
          </button>
          {flowResult && (
            <span className="text-sm font-medium text-foreground">
              {flowResult.valid ? 'Valid Flow JSON schema.' : `Validation failed: ${flowResult.errors.join(' | ')}`}
            </span>
          )}
        </div>
      </section>
        </>
      )}

      {/* Responsive Booking Page Settings Modal */}
      <AdminModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="Booking Page & WhatsApp Settings"
        subtitle="Customize your public booking page, enable/disable Appointments or Meetings, and configure your WhatsApp booking number."
        size="lg"
        busy={busyKey === 'booking:settings'}
      >
        <form onSubmit={(e) => void handleSaveSettings(e)} className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium sm:col-span-2">
            Public Page Title
            <input
              value={pageConfig.pageTitle}
              onChange={(e) => setPageConfig((p) => ({ ...p, pageTitle: e.target.value }))}
              placeholder={settingsMeta?.tenantName ?? 'e.g. Book with Acme Clinic'}
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium sm:col-span-2">
            Subtitle / Intro
            <textarea
              rows={2}
              value={pageConfig.pageSubtitle}
              onChange={(e) => setPageConfig((p) => ({ ...p, pageSubtitle: e.target.value }))}
              placeholder="Choose an appointment or meeting slot below."
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium">
            WhatsApp Number (for wa.me links)
            <input
              value={pageConfig.whatsappNumber}
              onChange={(e) => setPageConfig((p) => ({ ...p, whatsappNumber: e.target.value }))}
              placeholder="+91 9876543210"
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm"
            />
          </label>
          <label className="text-xs font-medium">
            Default Tab on Public Page
            <select
              value={pageConfig.defaultKind}
              onChange={(e) => setPageConfig((p) => ({ ...p, defaultKind: e.target.value as 'all' | BookingKind }))}
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="all">All (Appointments &amp; Meetings)</option>
              <option value="appointment">Appointments</option>
              <option value="meeting">Meetings</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={pageConfig.allowAppointments}
              onChange={(e) => setPageConfig((p) => ({ ...p, allowAppointments: e.target.checked }))}
            />
            Allow Appointment bookings
          </label>
          <label className="flex items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={pageConfig.allowMeetings}
              onChange={(e) => setPageConfig((p) => ({ ...p, allowMeetings: e.target.checked }))}
            />
            Allow Meeting bookings
          </label>
          <label className="text-xs font-medium sm:col-span-2">
            Welcome Banner Message
            <input
              value={pageConfig.welcomeMessage}
              onChange={(e) => setPageConfig((p) => ({ ...p, welcomeMessage: e.target.value }))}
              placeholder="Optional notice shown above the booking form"
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium sm:col-span-2">
            Confirmation Message (shown &amp; included in WhatsApp share)
            <textarea
              rows={2}
              value={pageConfig.confirmationMessage}
              onChange={(e) => setPageConfig((p) => ({ ...p, confirmationMessage: e.target.value }))}
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            />
          </label>
          <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setSettingsOpen(false)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" disabled={busyKey === 'booking:settings'} className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
              {busyKey === 'booking:settings' ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Edit Service Modal */}
      <AdminModal
        open={Boolean(editSvc)}
        onClose={() => setEditSvc(null)}
        title={`Edit Service: ${editSvc?.name ?? ''}`}
        size="md"
        busy={Boolean(editSvc && busyKey === `svc:edit:${editSvc.id}`)}
      >
        <form onSubmit={(e) => void handleUpdateService(e)} className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium sm:col-span-2">
            Name
            <input required value={editSvcName} onChange={(e) => setEditSvcName(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium sm:col-span-2">
            Description
            <input value={editSvcDesc} onChange={(e) => setEditSvcDesc(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium">
            Booking Kind
            <select value={editSvcKind} onChange={(e) => setEditSvcKind(e.target.value as BookingKind)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
              <option value="appointment">Appointment</option>
              <option value="meeting">Meeting</option>
            </select>
          </label>
          <label className="text-xs font-medium">
            Mode
            <select value={editSvcMode} onChange={(e) => setEditSvcMode(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
              <option value="in_person">In-person</option>
              <option value="online">Online video</option>
              <option value="phone">Phone call</option>
              <option value="custom">Custom</option>
            </select>
          </label>
          <label className="text-xs font-medium">
            Price ({editSvcCurrency})
            <input type="number" min={0} step="0.01" value={editSvcPrice} onChange={(e) => setEditSvcPrice(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium">
            Duration (mins)
            <input type="number" min={5} max={1440} value={editSvcDuration} onChange={(e) => setEditSvcDuration(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          {(resources.length > 0 || staff.length > 0) && (
            <div className="sm:col-span-2 grid gap-2 rounded-lg border border-border bg-muted/20 p-2.5 sm:grid-cols-2">
              {resources.length > 0 && (
                <div className="text-[11px]">
                  <p className="mb-1 font-semibold text-foreground">Assigned Seats / Rooms <span className="font-normal text-muted-foreground">(empty = all)</span></p>
                  <div className="flex flex-wrap gap-1.5">
                    {resources.map((r) => (
                      <label key={r.id} className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5">
                        <input
                          type="checkbox"
                          checked={editSvcResIds.includes(r.id)}
                          onChange={(e) =>
                            setEditSvcResIds((prev) => (e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id)))
                          }
                        />
                        {r.name}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {staff.length > 0 && (
                <div className="text-[11px]">
                  <p className="mb-1 font-semibold text-foreground">Assigned Staff <span className="font-normal text-muted-foreground">(empty = all)</span></p>
                  <div className="flex flex-wrap gap-1.5">
                    {staff.map((st) => (
                      <label key={st.id} className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5">
                        <input
                          type="checkbox"
                          checked={editSvcStaffIds.includes(st.id)}
                          onChange={(e) =>
                            setEditSvcStaffIds((prev) => (e.target.checked ? [...prev, st.id] : prev.filter((id) => id !== st.id)))
                          }
                        />
                        {st.display_name}
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          <label className="flex items-center gap-2 text-xs font-medium sm:col-span-2">
            <input type="checkbox" checked={editSvcActive} onChange={(e) => setEditSvcActive(e.target.checked)} />
            Active &amp; visible on public booking link / WhatsApp
          </label>
          <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setEditSvc(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" disabled={Boolean(editSvc && busyKey === `svc:edit:${editSvc.id}`)} className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Changes</button>
          </div>
        </form>
      </AdminModal>

      {/* Manual Create Appointment / Meeting Modal */}
      <AdminModal open={newBkOpen} onClose={() => setNewBkOpen(false)} title="Create Appointment / Meeting" subtitle="Automatically checks slot availability, prevents double-booking, syncs Contacts & triggers notifications." size="md" busy={busyKey === 'bk:create'}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await runAction('bk:create', 'Creating booking & checking availability...', async () => {
              const res = await fetch('/api/v1/bookings', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  serviceId: nbServiceId,
                  resourceId: nbResourceId || undefined,
                  staffId: nbStaffId || undefined,
                  customerName: nbCustName.trim(),
                  customerPhone: nbCustPhone.trim(),
                  customerEmail: nbCustEmail.trim() || undefined,
                  notes: nbNotes.trim() || undefined,
                  startsAtIso: new Date(nbStartLocal).toISOString(),
                  quantity: 1,
                  idempotencyKey: `ui-bk-${crypto.randomUUID()}`,
                  tenantTimezone: scheduleTz || 'Asia/Kolkata',
                }),
              });
              await readApiJson(res, 'Could not create booking');
              await fetchAll();
              return true;
            }, 'Appointment / meeting created!');
            if (ok) setNewBkOpen(false);
          }}
          className="space-y-3 text-xs"
        >
          <label className="block font-medium">Service / Meeting Type *
            <select required value={nbServiceId} onChange={(e) => setNbServiceId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm">
              {services.map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({s.booking_kind ?? 'appointment'} · {s.duration_minutes}m)</option>
              ))}
            </select>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="font-medium">Seat / Room (optional)
              <select value={nbResourceId} onChange={(e) => setNbResourceId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm">
                <option value="">Any / Auto</option>
                {resources.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
            <label className="font-medium">Staff Host (optional)
              <select value={nbStaffId} onChange={(e) => setNbStaffId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm">
                <option value="">Any / Auto</option>
                {staff.map((st) => <option key={st.id} value={st.id}>{st.display_name}</option>)}
              </select>
            </label>
          </div>
          <label className="block font-medium">Start Date &amp; Time *
            <input required type="datetime-local" value={nbStartLocal} onChange={(e) => setNbStartLocal(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="font-medium">Customer Name *<input required minLength={2} value={nbCustName} onChange={(e) => setNbCustName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            <label className="font-medium">Phone / WhatsApp *<input required minLength={7} value={nbCustPhone} onChange={(e) => setNbCustPhone(e.target.value)} placeholder="+91..." className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
          </div>
          <label className="block font-medium">Email (optional)<input type="email" value={nbCustEmail} onChange={(e) => setNbCustEmail(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
          <label className="block font-medium">Notes (optional)<input value={nbNotes} onChange={(e) => setNbNotes(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setNewBkOpen(false)} className="rounded-lg border border-border px-4 py-2 font-semibold">Cancel</button>
            <button type="submit" className="rounded-lg bg-[#006B5C] px-4 py-2 font-semibold text-white">Create Booking</button>
          </div>
        </form>
      </AdminModal>

      {/* Edit Booking Details Modal */}
      <AdminModal open={Boolean(editBkTarget)} onClose={() => setEditBkTarget(null)} title={`Edit Booking · ${editBkTarget?.customer_name ?? ''}`} size="md" busy={Boolean(editBkTarget && busyKey === `bk:edit:${editBkTarget.id}`)}>
        {editBkTarget && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await runAction(`bk:edit:${editBkTarget.id}`, 'Saving booking details...', async () => {
                const res = await fetch(`/api/v1/bookings/${editBkTarget.id}`, {
                  method: 'PATCH',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({
                    customerName: ebName.trim(),
                    customerPhone: ebPhone.trim(),
                    customerEmail: ebEmail.trim(),
                    notes: ebNotes.trim() || null,
                  }),
                });
                await readApiJson(res, 'Could not update booking');
                await fetchAll();
                return true;
              }, 'Booking details updated.');
              if (ok) setEditBkTarget(null);
            }}
            className="space-y-3 text-xs"
          >
            <label className="block font-medium">Customer Name *<input required minLength={2} value={ebName} onChange={(e) => setEbName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            <label className="block font-medium">Phone *<input required minLength={7} value={ebPhone} onChange={(e) => setEbPhone(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            <label className="block font-medium">Email<input type="email" value={ebEmail} onChange={(e) => setEbEmail(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            <label className="block font-medium">Notes<textarea rows={2} value={ebNotes} onChange={(e) => setEbNotes(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditBkTarget(null)} className="rounded-lg border border-border px-4 py-2 font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-[#006B5C] px-4 py-2 font-semibold text-white">Save Changes</button>
            </div>
          </form>
        )}
      </AdminModal>

      {/* Delete Booking Confirmation Modal */}
      <AdminModal open={Boolean(delBkTarget)} onClose={() => setDelBkTarget(null)} title="Delete Booking?" subtitle={`Permanently delete ${delBkTarget?.customer_name ?? ''}'s booking and free its slot?`} role="alertdialog" size="sm" busy={Boolean(delBkTarget && busyKey === `bk:del:${delBkTarget.id}`)}>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={() => setDelBkTarget(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
          <button
            type="button"
            onClick={async () => {
              if (!delBkTarget) return;
              const ok = await runAction(`bk:del:${delBkTarget.id}`, 'Deleting booking...', async () => {
                const res = await fetch(`/api/v1/bookings/${delBkTarget.id}`, { method: 'DELETE' });
                await readApiJson(res, 'Could not delete booking');
                await fetchAll();
                return true;
              }, 'Booking deleted.');
              if (ok) setDelBkTarget(null);
            }}
            className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
          >
            Delete Permanently
          </button>
        </div>
      </AdminModal>
    </div>
  );
}
