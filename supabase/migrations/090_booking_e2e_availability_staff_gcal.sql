-- ============================================================================
-- Migration 090: End-to-End Booking, Staff GiST Guard, Customer Email,
-- Working Hours / Holiday RLS Fix, Service Assignment Isolation & Google Calendar
-- ============================================================================
-- Idempotent, additive, zero destructive operations on existing booking data.

-- 1. Bookings: customer_email, notes, Google Calendar sync tracking, reschedule chain
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS customer_email text,
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS calendar_sync_status text NOT NULL DEFAULT 'not_connected',
  ADD COLUMN IF NOT EXISTS calendar_sync_error text,
  ADD COLUMN IF NOT EXISTS rescheduled_from_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL;

DO $$ BEGIN
  ALTER TABLE public.bookings
    ADD CONSTRAINT bookings_calendar_sync_status_check
    CHECK (calendar_sync_status IN ('not_connected', 'synced', 'pending', 'error', 'deleted'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Atomic PostgreSQL double-booking guard for STAFF (matching resource_id guard in 080!)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'bookings_staff_no_overlap'
  ) THEN
    ALTER TABLE public.bookings
      ADD CONSTRAINT bookings_staff_no_overlap
      EXCLUDE USING gist (
        staff_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
      ) WHERE (staff_id IS NOT NULL AND status IN ('hold', 'pending_payment', 'confirmed', 'checked_in'));
  END IF;
END $$;

-- Composite indexes for fast tenant-scoped real-time availability lookups
CREATE INDEX IF NOT EXISTS idx_bookings_tenant_staff_start
  ON public.bookings(tenant_id, staff_id, starts_at)
  WHERE staff_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bookings_tenant_resource_start
  ON public.bookings(tenant_id, resource_id, starts_at)
  WHERE resource_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bookings_tenant_status_start
  ON public.bookings(tenant_id, status, starts_at);

CREATE INDEX IF NOT EXISTS idx_availability_rules_tenant_day
  ON public.availability_rules(tenant_id, weekday);

CREATE INDEX IF NOT EXISTS idx_availability_exceptions_tenant
  ON public.availability_exceptions(tenant_id);

-- 2. Staff contact metadata
ALTER TABLE public.staff_members
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS role_title text,
  ADD COLUMN IF NOT EXISTS phone_e164 text;

-- 3. Google Calendar / Meeting integration metadata + unique (tenant_id, provider)
ALTER TABLE public.meeting_integrations
  ADD COLUMN IF NOT EXISTS calendar_id text NOT NULL DEFAULT 'primary',
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'meeting_integrations_tenant_provider_key'
  ) THEN
    ALTER TABLE public.meeting_integrations
      ADD CONSTRAINT meeting_integrations_tenant_provider_key
      UNIQUE (tenant_id, provider);
  END IF;
END $$;

-- 4. Cross-tenant link guard triggers on staff_service_assignments & resource_service_assignments
CREATE OR REPLACE FUNCTION public.check_staff_service_same_tenant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff_tenant uuid;
  v_service_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_staff_tenant FROM public.staff_members WHERE id = NEW.staff_id;
  SELECT tenant_id INTO v_service_tenant FROM public.booking_services WHERE id = NEW.service_id;
  IF v_staff_tenant IS NULL OR v_service_tenant IS NULL OR v_staff_tenant <> v_service_tenant THEN
    RAISE EXCEPTION 'Cross-tenant staff/service assignment is forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_staff_service_same_tenant ON public.staff_service_assignments;
CREATE TRIGGER trg_staff_service_same_tenant
  BEFORE INSERT OR UPDATE ON public.staff_service_assignments
  FOR EACH ROW EXECUTE FUNCTION public.check_staff_service_same_tenant();

CREATE OR REPLACE FUNCTION public.check_resource_service_same_tenant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res_tenant uuid;
  v_service_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_res_tenant FROM public.resources WHERE id = NEW.resource_id;
  SELECT tenant_id INTO v_service_tenant FROM public.booking_services WHERE id = NEW.service_id;
  IF v_res_tenant IS NULL OR v_service_tenant IS NULL OR v_res_tenant <> v_service_tenant THEN
    RAISE EXCEPTION 'Cross-tenant resource/service assignment is forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_resource_service_same_tenant ON public.resource_service_assignments;
CREATE TRIGGER trg_resource_service_same_tenant
  BEFORE INSERT OR UPDATE ON public.resource_service_assignments
  FOR EACH ROW EXECUTE FUNCTION public.check_resource_service_same_tenant();

-- 5. Fix missing RLS SELECT policies (Working hours & Holidays silently returned []!)
GRANT SELECT ON TABLE
  public.availability_rules,
  public.availability_exceptions,
  public.staff_service_assignments,
  public.resource_service_assignments,
  public.booking_reminders
TO authenticated;

DROP POLICY IF EXISTS availability_rules_read ON public.availability_rules;
CREATE POLICY availability_rules_read ON public.availability_rules
  FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));

DROP POLICY IF EXISTS availability_exceptions_read ON public.availability_exceptions;
CREATE POLICY availability_exceptions_read ON public.availability_exceptions
  FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));

DROP POLICY IF EXISTS staff_service_assignments_read ON public.staff_service_assignments;
CREATE POLICY staff_service_assignments_read ON public.staff_service_assignments
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff_members s
      WHERE s.id = staff_service_assignments.staff_id
        AND public.is_tenant_member_active(s.tenant_id)
    )
    AND EXISTS (
      SELECT 1 FROM public.booking_services bs
      WHERE bs.id = staff_service_assignments.service_id
        AND public.is_tenant_member_active(bs.tenant_id)
    )
  );

DROP POLICY IF EXISTS resource_service_assignments_read ON public.resource_service_assignments;
CREATE POLICY resource_service_assignments_read ON public.resource_service_assignments
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.resources r
      WHERE r.id = resource_service_assignments.resource_id
        AND public.is_tenant_member_active(r.tenant_id)
    )
    AND EXISTS (
      SELECT 1 FROM public.booking_services bs
      WHERE bs.id = resource_service_assignments.service_id
        AND public.is_tenant_member_active(bs.tenant_id)
    )
  );

DROP POLICY IF EXISTS booking_reminders_read ON public.booking_reminders;
CREATE POLICY booking_reminders_read ON public.booking_reminders
  FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));

-- Strictly column-scoped SELECT on meeting_integrations: NEVER expose encrypted tokens!
GRANT SELECT (
  id, tenant_id, provider, external_account_email, calendar_id,
  status, token_expires_at, last_synced_at, last_error, created_at, updated_at
) ON TABLE public.meeting_integrations TO authenticated;

DROP POLICY IF EXISTS meeting_integrations_read_meta ON public.meeting_integrations;
CREATE POLICY meeting_integrations_read_meta ON public.meeting_integrations
  FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));
