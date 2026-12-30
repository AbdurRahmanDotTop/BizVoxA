-- CI verification checks for Migration 075 (BizVoxa SaaS Core)
DO $$
DECLARE
  expected_tables text[] := ARRAY[
    'tenants','workspaces','tenant_settings','tenant_memberships',
    'permissions','role_permissions','platform_role_assignments',
    'support_sessions','audit_logs','consent_records','plans',
    'plan_features','coupons','subscriptions','subscription_items',
    'usage_counters','usage_events','feature_flags','cms_entries',
    'notification_preferences','onboarding_steps','public_inquiries'
  ];
  tbl text;
  rls_on boolean;
  plan_count int;
  non_null_prices int;
BEGIN
  FOREACH tbl IN ARRAY expected_tables LOOP
    SELECT c.relrowsecurity INTO rls_on
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = tbl;
    IF rls_on IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Table public.% missing or RLS disabled', tbl;
    END IF;
  END LOOP;

  SELECT count(*) INTO plan_count FROM public.plans;
  IF plan_count < 5 THEN
    RAISE EXCEPTION 'Expected >= 5 seeded plans, got %', plan_count;
  END IF;

  SELECT count(*) INTO non_null_prices
  FROM public.plans
  WHERE monthly_price_minor IS NOT NULL OR annual_price_minor IS NOT NULL;
  IF non_null_prices > 0 THEN
    RAISE EXCEPTION 'Found % non-null seed plan prices; owner approval required', non_null_prices;
  END IF;

  IF has_table_privilege('anon', 'public.audit_logs', 'SELECT') THEN
    RAISE EXCEPTION 'anon must not read audit_logs';
  END IF;
  IF has_table_privilege('authenticated', 'public.audit_logs', 'DELETE')
     OR has_table_privilege('authenticated', 'public.audit_logs', 'UPDATE') THEN
    RAISE EXCEPTION 'audit_logs must be append-only';
  END IF;
END $$;
