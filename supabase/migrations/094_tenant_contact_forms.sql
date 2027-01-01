-- ============================================================================
-- Migration 094: Tenant-Scoped Shareable Public Contact Forms & Submissions
-- ============================================================================
-- Strictly additive. Reuses existing `tenants`, `accounts`, `contacts`, `tags`,
-- `contact_tags`, `custom_fields`, and `contact_custom_values`.
-- Enforces strict tenant isolation + Super Admin full cross-tenant control.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.contact_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$'),
  description text,
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  fields_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  appearance_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  thank_you_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  auto_tag_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  auto_tag_names jsonb NOT NULL DEFAULT '[]'::jsonb,
  duplicate_strategy text NOT NULL DEFAULT 'update_existing'
    CHECK (duplicate_strategy IN ('update_existing', 'fill_empty_only', 'keep_existing')),
  submission_count integer NOT NULL DEFAULT 0 CHECK (submission_count >= 0),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_contact_forms_tenant_created
  ON public.contact_forms (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_contact_forms_account
  ON public.contact_forms (account_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_contact_forms_one_default_per_tenant
  ON public.contact_forms (tenant_id)
  WHERE (is_default = true);

CREATE TABLE IF NOT EXISTS public.contact_form_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id uuid NOT NULL REFERENCES public.contact_forms(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  was_duplicate_match boolean NOT NULL DEFAULT false,
  match_reason text CHECK (match_reason IS NULL OR match_reason IN ('phone', 'email')),
  values_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  assigned_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  consent_accepted boolean NOT NULL DEFAULT true,
  consent_version text NOT NULL DEFAULT 'dpdp-2026-12',
  ip_hash text,
  user_agent text,
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'reviewed', 'archived', 'spam')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_contact_form_submissions_tenant_created
  ON public.contact_form_submissions (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_contact_form_submissions_form_created
  ON public.contact_form_submissions (form_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_contact_form_submissions_contact
  ON public.contact_form_submissions (contact_id)
  WHERE contact_id IS NOT NULL;

ALTER TABLE public.contact_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_form_submissions ENABLE ROW LEVEL SECURITY;

-- contact_forms policies: Super Admin full access; tenant members read; owner/admin/manager write
DROP POLICY IF EXISTS contact_forms_select ON public.contact_forms;
CREATE POLICY contact_forms_select ON public.contact_forms
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.platform_role_assignments pra
      WHERE pra.user_id = (SELECT auth.uid()) AND pra.role = 'super_admin'
    )
    OR EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.user_id = (SELECT auth.uid())
        AND tm.tenant_id = contact_forms.tenant_id
        AND tm.is_active = true
    )
  );

DROP POLICY IF EXISTS contact_forms_write ON public.contact_forms;
CREATE POLICY contact_forms_write ON public.contact_forms
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.platform_role_assignments pra
      WHERE pra.user_id = (SELECT auth.uid()) AND pra.role = 'super_admin'
    )
    OR EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.user_id = (SELECT auth.uid())
        AND tm.tenant_id = contact_forms.tenant_id
        AND tm.is_active = true
        AND tm.role IN ('owner', 'admin', 'manager')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.platform_role_assignments pra
      WHERE pra.user_id = (SELECT auth.uid()) AND pra.role = 'super_admin'
    )
    OR EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.user_id = (SELECT auth.uid())
        AND tm.tenant_id = contact_forms.tenant_id
        AND tm.is_active = true
        AND tm.role IN ('owner', 'admin', 'manager')
    )
  );

-- contact_form_submissions policies: Super Admin full access; tenant members read; contact writers update/delete
DROP POLICY IF EXISTS contact_form_submissions_select ON public.contact_form_submissions;
CREATE POLICY contact_form_submissions_select ON public.contact_form_submissions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.platform_role_assignments pra
      WHERE pra.user_id = (SELECT auth.uid()) AND pra.role = 'super_admin'
    )
    OR EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.user_id = (SELECT auth.uid())
        AND tm.tenant_id = contact_form_submissions.tenant_id
        AND tm.is_active = true
    )
  );

DROP POLICY IF EXISTS contact_form_submissions_write ON public.contact_form_submissions;
CREATE POLICY contact_form_submissions_write ON public.contact_form_submissions
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.platform_role_assignments pra
      WHERE pra.user_id = (SELECT auth.uid()) AND pra.role = 'super_admin'
    )
    OR EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.user_id = (SELECT auth.uid())
        AND tm.tenant_id = contact_form_submissions.tenant_id
        AND tm.is_active = true
        AND tm.role IN ('owner', 'admin', 'manager', 'agent', 'sales', 'booking_desk')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.platform_role_assignments pra
      WHERE pra.user_id = (SELECT auth.uid()) AND pra.role = 'super_admin'
    )
    OR EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.user_id = (SELECT auth.uid())
        AND tm.tenant_id = contact_form_submissions.tenant_id
        AND tm.is_active = true
        AND tm.role IN ('owner', 'admin', 'manager', 'agent', 'sales', 'booking_desk')
    )
  );

-- Atomic submission counter helper (service_role only)
CREATE OR REPLACE FUNCTION public.increment_contact_form_submission_count(p_form_id uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.contact_forms
     SET submission_count = submission_count + 1,
         updated_at = now()
   WHERE id = p_form_id
   RETURNING submission_count;
$$;

REVOKE ALL ON FUNCTION public.increment_contact_form_submission_count(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_contact_form_submission_count(uuid) TO service_role;
