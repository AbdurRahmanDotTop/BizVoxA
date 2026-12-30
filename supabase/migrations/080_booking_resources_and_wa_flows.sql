-- ============================================================================
-- Migration 080: Native Booking Engine, Seats/Rooms/Staff, Atomic GiST
-- Double-Booking Exclusion & Meta WhatsApp Flows (PRD-P7)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "btree_gist";

DO $$ BEGIN
  CREATE TYPE public.booking_status_enum AS ENUM (
    'draft','hold','pending_payment','confirmed','checked_in','completed',
    'expired','cancelled','rescheduled','no_show','payment_failed',
    'refund_pending','refunded'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.service_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS public.locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  address text,
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (id, tenant_id)
);

CREATE TABLE IF NOT EXISTS public.booking_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  category_id uuid REFERENCES public.service_categories(id) ON DELETE SET NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  image_key text,
  price_minor bigint NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  tax_inclusive boolean NOT NULL DEFAULT true,
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
  buffer_before_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_before_minutes BETWEEN 0 AND 240),
  buffer_after_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_after_minutes BETWEEN 0 AND 240),
  payment_mode text NOT NULL DEFAULT 'none'
    CHECK (payment_mode IN ('none','online_full','deposit_fixed','deposit_percent','offline_allowed','pay_later')),
  deposit_value bigint NOT NULL DEFAULT 0 CHECK (deposit_value >= 0),
  hold_ttl_minutes integer NOT NULL DEFAULT 10 CHECK (hold_ttl_minutes BETWEEN 2 AND 120),
  meeting_type text NOT NULL DEFAULT 'in_person'
    CHECK (meeting_type IN ('in_person','online','phone','custom')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);

CREATE TABLE IF NOT EXISTS public.staff_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  display_name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (id, tenant_id)
);

CREATE TABLE IF NOT EXISTS public.staff_service_assignments (
  staff_id uuid NOT NULL REFERENCES public.staff_members(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES public.booking_services(id) ON DELETE CASCADE,
  PRIMARY KEY (staff_id, service_id)
);

CREATE TABLE IF NOT EXISTS public.resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  name text NOT NULL, -- e.g. 'Seat 1', 'Room A', 'Desk 4'
  kind text NOT NULL DEFAULT 'seat' CHECK (kind IN ('seat','room','desk','equipment','vehicle','capacity_pool')),
  capacity integer NOT NULL DEFAULT 1 CHECK (capacity >= 1),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (id, tenant_id)
);

CREATE TABLE IF NOT EXISTS public.resource_service_assignments (
  resource_id uuid NOT NULL REFERENCES public.resources(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES public.booking_services(id) ON DELETE CASCADE,
  PRIMARY KEY (resource_id, service_id)
);

CREATE TABLE IF NOT EXISTS public.availability_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  location_id uuid REFERENCES public.locations(id) ON DELETE CASCADE,
  resource_id uuid REFERENCES public.resources(id) ON DELETE CASCADE,
  staff_id uuid REFERENCES public.staff_members(id) ON DELETE CASCADE,
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_hhmm text NOT NULL CHECK (start_hhmm ~ '^\d{2}:\d{2}$'),
  end_hhmm text NOT NULL CHECK (end_hhmm ~ '^\d{2}:\d{2}$'),
  slot_interval_minutes integer NOT NULL DEFAULT 30 CHECK (slot_interval_minutes BETWEEN 5 AND 240)
);

CREATE TABLE IF NOT EXISTS public.availability_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  resource_id uuid REFERENCES public.resources(id) ON DELETE CASCADE,
  staff_id uuid REFERENCES public.staff_members(id) ON DELETE CASCADE,
  blocked_range tstzrange NOT NULL,
  reason text
);

CREATE TABLE IF NOT EXISTS public.bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  service_id uuid NOT NULL,
  location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  resource_id uuid,
  staff_id uuid,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  customer_phone_e164 text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  tenant_timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  status public.booking_status_enum NOT NULL DEFAULT 'hold',
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  hold_expires_at timestamptz,
  idempotency_key text NOT NULL UNIQUE,
  public_token_hash text UNIQUE,
  meeting_url text,
  external_calendar_event_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (service_id, tenant_id) REFERENCES public.booking_services(id, tenant_id),
  FOREIGN KEY (resource_id, tenant_id) REFERENCES public.resources(id, tenant_id),
  FOREIGN KEY (staff_id, tenant_id) REFERENCES public.staff_members(id, tenant_id),
  -- Atomic double-booking prevention for exclusive seats/rooms/staff!
  EXCLUDE USING gist (
    resource_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (resource_id IS NOT NULL AND status IN ('hold','pending_payment','confirmed','checked_in'))
);
CREATE INDEX IF NOT EXISTS idx_bookings_tenant_start ON public.bookings(tenant_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_bookings_hold_expiry ON public.bookings(hold_expires_at) WHERE status = 'hold';

CREATE TABLE IF NOT EXISTS public.resource_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  released_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.booking_attendees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text,
  phone_e164 text
);

CREATE TABLE IF NOT EXISTS public.booking_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  from_status text,
  to_status text,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.booking_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  minutes_before integer NOT NULL,
  scheduled_for timestamptz NOT NULL,
  sent_at timestamptz
);

-- Real Meta WhatsApp Flows (distinct from internal chatbot `flows`!)
CREATE TABLE IF NOT EXISTS public.wa_flow_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  meta_flow_id text,
  name text NOT NULL,
  schema_version text NOT NULL,
  flow_json jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','deprecated')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.wa_flow_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  public_key_pem text NOT NULL,
  private_key_enc text NOT NULL,
  key_version integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.wa_flow_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  flow_definition_id uuid REFERENCES public.wa_flow_definitions(id) ON DELETE SET NULL,
  flow_token_hash text NOT NULL UNIQUE,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'service_categories','locations','booking_services','staff_members',
    'staff_service_assignments','resources','resource_service_assignments',
    'availability_rules','availability_exceptions','bookings','resource_holds',
    'booking_attendees','booking_events','booking_reminders',
    'wa_flow_definitions','wa_flow_keys','wa_flow_submissions'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
  END LOOP;
END $$;

-- Strictly hide encrypted Flow private key from ALL client roles!
GRANT SELECT (id, tenant_id, public_key_pem, is_active, created_at) ON TABLE public.wa_flow_keys TO authenticated;
CREATE POLICY wa_flow_keys_read_pub ON public.wa_flow_keys FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));

GRANT SELECT ON TABLE public.service_categories, public.locations, public.booking_services,
  public.staff_members, public.resources, public.bookings, public.booking_events,
  public.wa_flow_definitions TO authenticated;
CREATE POLICY booking_services_read ON public.booking_services FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY bookings_read ON public.bookings FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY resources_read ON public.resources FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY locations_read ON public.locations FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY staff_read ON public.staff_members FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY categories_read ON public.service_categories FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY booking_events_read ON public.booking_events FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY wa_flow_defs_read ON public.wa_flow_definitions FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
