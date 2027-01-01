-- ============================================================================
-- Migration 093: Platform Contact Enquiries, Demo/Meeting/Appointment Bookings
-- & Atomic Double-Booking Protection (Strictly Additive on `public_inquiries`)
-- ============================================================================
-- Reuses existing `public.public_inquiries` and `public.platform_settings` —
-- ZERO duplicate inquiry, booking, or settings tables.
-- ============================================================================

-- 1. Broaden kind & status checks while keeping 100% backward compatibility
ALTER TABLE public.public_inquiries
  DROP CONSTRAINT IF EXISTS public_inquiries_kind_check;
ALTER TABLE public.public_inquiries
  ADD CONSTRAINT public_inquiries_kind_check
  CHECK (kind IN ('contact', 'book_demo', 'meeting', 'appointment'));

ALTER TABLE public.public_inquiries
  DROP CONSTRAINT IF EXISTS public_inquiries_status_check;
ALTER TABLE public.public_inquiries
  ADD CONSTRAINT public_inquiries_status_check
  CHECK (
    status IN (
      'new',
      'pending',
      'in_progress',
      'contacted',
      'scheduled',
      'confirmed',
      'resolved',
      'completed',
      'cancelled',
      'closed',
      'spam'
    )
  );

-- 2. Add structured fields for Contact subjects & Demo/Meeting/Appointment slots
ALTER TABLE public.public_inquiries
  ADD COLUMN IF NOT EXISTS subject text,
  ADD COLUMN IF NOT EXISTS team_size text,
  ADD COLUMN IF NOT EXISTS booking_date date,
  ADD COLUMN IF NOT EXISTS slot_start text,
  ADD COLUMN IF NOT EXISTS slot_end text,
  ADD COLUMN IF NOT EXISTS duration_minutes integer CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 5 AND 480),
  ADD COLUMN IF NOT EXISTS capacity_units integer NOT NULL DEFAULT 1 CHECK (capacity_units >= 1),
  ADD COLUMN IF NOT EXISTS reference_code text,
  ADD COLUMN IF NOT EXISTS admin_notes text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_public_inquiries_kind_created
  ON public.public_inquiries (kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_public_inquiries_booking_slot
  ON public.public_inquiries (booking_date, slot_start, status)
  WHERE booking_date IS NOT NULL;

-- Backfill reference_code cleanly on existing rows where null
UPDATE public.public_inquiries
SET reference_code = UPPER(
  CASE kind
    WHEN 'book_demo' THEN 'BVX-DEMO-'
    WHEN 'meeting' THEN 'BVX-MTG-'
    WHEN 'appointment' THEN 'BVX-APT-'
    ELSE 'BVX-INQ-'
  END || SUBSTRING(REPLACE(id::text, '-', ''), 1, 8)
)
WHERE reference_code IS NULL;

-- 3. Seed default platform scheduling rules inside existing `platform_settings`
INSERT INTO public.platform_settings (key, category, label, description, value_json, is_public)
VALUES (
  'platform_booking_schedule',
  'general',
  'Platform Demo, Meeting & Appointment Schedule',
  'Admin-managed working days, time windows, duration, buffer, capacity, holidays, and blocked slots for /book-demo and Admin bookings.',
  '{
    "timezone": "Asia/Kolkata",
    "slotDurationMinutes": 30,
    "bufferMinutes": 15,
    "capacityPerSlot": 1,
    "minNoticeMinutes": 60,
    "maxAdvanceDays": 45,
    "workingDays": {
      "0": { "enabled": false, "windows": [] },
      "1": { "enabled": true, "windows": [{ "start": "10:00", "end": "13:00" }, { "start": "14:00", "end": "18:00" }] },
      "2": { "enabled": true, "windows": [{ "start": "10:00", "end": "13:00" }, { "start": "14:00", "end": "18:00" }] },
      "3": { "enabled": true, "windows": [{ "start": "10:00", "end": "13:00" }, { "start": "14:00", "end": "18:00" }] },
      "4": { "enabled": true, "windows": [{ "start": "10:00", "end": "13:00" }, { "start": "14:00", "end": "18:00" }] },
      "5": { "enabled": true, "windows": [{ "start": "10:00", "end": "13:00" }, { "start": "14:00", "end": "18:00" }] },
      "6": { "enabled": true, "windows": [{ "start": "10:00", "end": "14:00" }] }
    },
    "holidays": [],
    "blockedSlots": [],
    "specialSchedules": [],
    "enabledKinds": { "book_demo": true, "meeting": true, "appointment": true },
    "defaultNotificationEmail": "Support@BizVoxa.Top"
  }'::jsonb,
  true
)
ON CONFLICT (key) DO NOTHING;

-- 4. Atomic double-booking protection RPC (transaction-scoped advisory lock)
CREATE OR REPLACE FUNCTION public.create_platform_booking_atomic(
  p_kind text,
  p_name text,
  p_email text,
  p_phone_e164 text,
  p_company text,
  p_subject text,
  p_message text,
  p_team_size text,
  p_booking_date date,
  p_slot_start text,
  p_slot_end text,
  p_duration_minutes integer,
  p_capacity_units integer,
  p_max_capacity integer,
  p_timezone text,
  p_status text,
  p_reference_code text,
  p_admin_notes text,
  p_consent_version text,
  p_ip_hash text,
  p_ignore_conflict boolean DEFAULT false
)
RETURNS public.public_inquiries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_used_capacity integer := 0;
  v_row public.public_inquiries;
BEGIN
  IF p_kind NOT IN ('book_demo', 'meeting', 'appointment') THEN
    RAISE EXCEPTION 'INVALID_BOOKING_KIND' USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent attempts for the exact same date & time window
  PERFORM pg_advisory_xact_lock(hashtext('bvx_platform_booking:' || p_booking_date::text || ':' || COALESCE(p_slot_start, '')));

  IF NOT p_ignore_conflict THEN
    SELECT COALESCE(SUM(capacity_units), 0)
      INTO v_used_capacity
      FROM public.public_inquiries
     WHERE kind IN ('book_demo', 'meeting', 'appointment')
       AND booking_date = p_booking_date
       AND status NOT IN ('cancelled', 'closed', 'spam')
       AND slot_start IS NOT NULL
       AND slot_end IS NOT NULL
       AND (slot_start < p_slot_end AND slot_end > p_slot_start);

    IF v_used_capacity + GREATEST(1, COALESCE(p_capacity_units, 1)) > GREATEST(1, COALESCE(p_max_capacity, 1)) THEN
      RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = '23P01';
    END IF;
  END IF;

  INSERT INTO public.public_inquiries (
    kind,
    name,
    email,
    phone_e164,
    company,
    subject,
    message,
    team_size,
    booking_date,
    slot_start,
    slot_end,
    duration_minutes,
    capacity_units,
    preferred_slot_note,
    timezone,
    status,
    reference_code,
    admin_notes,
    consent_version,
    consented_at,
    ip_hash,
    updated_at
  )
  VALUES (
    p_kind,
    p_name,
    p_email,
    p_phone_e164,
    p_company,
    p_subject,
    p_message,
    p_team_size,
    p_booking_date,
    p_slot_start,
    p_slot_end,
    p_duration_minutes,
    GREATEST(1, COALESCE(p_capacity_units, 1)),
    p_booking_date::text || ' ' || p_slot_start || '-' || p_slot_end || COALESCE(' (' || p_team_size || ')', ''),
    COALESCE(NULLIF(p_timezone, ''), 'Asia/Kolkata'),
    COALESCE(NULLIF(p_status, ''), 'scheduled'),
    p_reference_code,
    p_admin_notes,
    COALESCE(NULLIF(p_consent_version, ''), 'dpdp-2026-12'),
    now(),
    p_ip_hash,
    now()
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.create_platform_booking_atomic(
  text, text, text, text, text, text, text, text, date, text, text, integer, integer, integer, text, text, text, text, text, text, boolean
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_platform_booking_atomic(
  text, text, text, text, text, text, text, text, date, text, text, integer, integer, integer, text, text, text, text, text, text, boolean
) TO service_role;
