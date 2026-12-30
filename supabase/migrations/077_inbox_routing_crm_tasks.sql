-- ============================================================================
-- Migration 077: Teams, Smart Routing, Soft Reply Locks, Dynamic Segments,
-- Leads, Tasks, Audited Exports & CRM Extensions (PRD-P4)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  routing_strategy text NOT NULL DEFAULT 'round_robin'
    CHECK (routing_strategy IN ('manual','round_robin','least_open')),
  round_robin_cursor integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (id, tenant_id)
);

CREATE TABLE IF NOT EXISTS public.team_members (
  team_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  max_open_conversations integer NOT NULL DEFAULT 25 CHECK (max_open_conversations BETWEEN 1 AND 500),
  is_available boolean NOT NULL DEFAULT true,
  PRIMARY KEY (team_id, user_id),
  FOREIGN KEY (team_id, tenant_id) REFERENCES public.teams(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.conversation_soft_locks (
  conversation_id uuid PRIMARY KEY REFERENCES public.conversations(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  agent_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  locked_until timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS public.segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  filter_ast jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS public.leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  source text NOT NULL DEFAULT 'whatsapp'
    CHECK (source IN ('whatsapp','ctwa_ad','web_form','widget','api','manual')),
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new','qualified','converted','lost')),
  owner_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_leads_tenant_status ON public.leads(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description text,
  due_at timestamptz,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','cancelled')),
  assigned_to uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  deal_id uuid REFERENCES public.deals(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tasks_tenant_due ON public.tasks(tenant_id, status, due_at);

CREATE TABLE IF NOT EXISTS public.export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('contacts_csv','conversations_zip','bookings_csv','payments_csv')),
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','ready','failed','expired')),
  storage_key text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Additive columns on existing CRM/inbox tables
ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS locale text NOT NULL DEFAULT 'en-IN',
  ADD COLUMN IF NOT EXISTS opt_in_status text NOT NULL DEFAULT 'unknown'
    CHECK (opt_in_status IN ('unknown','opted_in','opted_out'));

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS connection_id uuid REFERENCES public.wa_connections(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low','normal','high','urgent')),
  ADD COLUMN IF NOT EXISTS automation_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS handover_reason text;

ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS value_minor bigint CHECK (value_minor IS NULL OR value_minor >= 0),
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$');

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['teams','team_members','conversation_soft_locks','segments','leads','tasks','export_jobs'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id))', tbl || '_member_read', tbl);
  END LOOP;
END $$;
