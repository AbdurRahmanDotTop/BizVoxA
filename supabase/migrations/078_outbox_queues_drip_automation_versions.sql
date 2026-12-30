-- ============================================================================
-- Migration 078: Transactional Outbox, Priority Queue/DLQ, Campaign Click
-- Tracking, Drip Sequences & Versioned Automation Snapshots (PRD-P5)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.outbox_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  job_type text NOT NULL, -- 'broadcast_send' | 'drip_step' | 'booking_reminder' | 'webhook_delivery' | 'catalog_sync'
  -- Priority: 1=inbox/otp > 2=booking/payment > 3=reminder/drip > 4=broadcast > 5=sync
  priority smallint NOT NULL DEFAULT 4 CHECK (priority BETWEEN 1 AND 5),
  idempotency_key text NOT NULL UNIQUE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','completed','dead_letter','cancelled')),
  run_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  last_error_redacted text,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending
  ON public.outbox_jobs(priority, run_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_outbox_tenant_status
  ON public.outbox_jobs(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.queue_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.outbox_jobs(id) ON DELETE CASCADE,
  attempt_no integer NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('ok','retry','dead_letter','cancelled')),
  error_redacted text,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.campaign_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  campaign_id uuid REFERENCES public.broadcasts(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  target_url text NOT NULL CHECK (target_url ~ '^https?://'),
  click_count bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.drip_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','archived')),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  quiet_hours_start text, -- e.g. '21:00'
  quiet_hours_end text,   -- e.g. '09:00'
  max_messages_per_day integer NOT NULL DEFAULT 2 CHECK (max_messages_per_day BETWEEN 1 AND 10),
  exit_on_reply boolean NOT NULL DEFAULT true,
  exit_on_handover boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.drip_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id uuid NOT NULL REFERENCES public.drip_sequences(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  step_order integer NOT NULL,
  delay_minutes integer NOT NULL DEFAULT 0 CHECK (delay_minutes >= 0),
  template_id uuid REFERENCES public.message_templates(id) ON DELETE SET NULL,
  message_text text,
  UNIQUE (sequence_id, step_order)
);

CREATE TABLE IF NOT EXISTS public.drip_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id uuid NOT NULL REFERENCES public.drip_sequences(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  current_step_order integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','completed','exited_opt_out','exited_reply','exited_handover','paused','failed')),
  next_run_at timestamptz,
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sequence_id, contact_id)
);

CREATE TABLE IF NOT EXISTS public.automation_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  automation_id uuid NOT NULL REFERENCES public.automations(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  version_no integer NOT NULL,
  graph_json jsonb NOT NULL,
  is_published boolean NOT NULL DEFAULT false,
  published_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (automation_id, version_no)
);

CREATE TABLE IF NOT EXISTS public.automation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  automation_version_id uuid NOT NULL REFERENCES public.automation_versions(id),
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'running'
    CHECK (status IN ('running','waiting','completed','failed','cancelled')),
  step_count integer NOT NULL DEFAULT 0,
  max_steps integer NOT NULL DEFAULT 50,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.automation_run_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.automation_runs(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('ok','skipped','failed')),
  input_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_redacted text,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Atomic SKIP LOCKED worker claim RPC (service-role only)
CREATE OR REPLACE FUNCTION public.claim_outbox_jobs(p_limit integer DEFAULT 25)
RETURNS SETOF public.outbox_jobs
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH picked AS (
    SELECT id
    FROM public.outbox_jobs
    WHERE status = 'pending' AND run_at <= now()
    ORDER BY priority ASC, run_at ASC
    LIMIT LEAST(GREATEST(p_limit, 1), 100)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.outbox_jobs j
  SET status = 'processing',
      attempts = j.attempts + 1,
      locked_until = now() + interval '5 minutes',
      updated_at = now()
  FROM picked
  WHERE j.id = picked.id
  RETURNING j.*;
$$;
REVOKE ALL ON FUNCTION public.claim_outbox_jobs(integer) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'outbox_jobs','queue_attempts','campaign_links','drip_sequences',
    'drip_steps','drip_enrollments','automation_versions','automation_runs','automation_run_steps'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
  END LOOP;
END $$;

GRANT SELECT ON TABLE public.drip_sequences, public.drip_steps, public.drip_enrollments,
  public.automation_versions, public.automation_runs, public.campaign_links TO authenticated;
CREATE POLICY drip_seq_read ON public.drip_sequences FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY drip_steps_read ON public.drip_steps FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY drip_enroll_read ON public.drip_enrollments FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY auto_ver_read ON public.automation_versions FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY auto_runs_read ON public.automation_runs FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY campaign_links_read ON public.campaign_links FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
