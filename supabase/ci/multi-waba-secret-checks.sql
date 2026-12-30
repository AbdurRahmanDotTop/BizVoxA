-- CI verification checks for Migration 076 (Multi-WABA & Credential Hiding)
DO $$
BEGIN
  IF has_table_privilege('anon', 'public.wa_credentials', 'SELECT')
     OR has_table_privilege('authenticated', 'public.wa_credentials', 'SELECT')
     OR has_table_privilege('authenticated', 'public.wa_credentials', 'INSERT')
     OR has_table_privilege('authenticated', 'public.wa_credentials', 'UPDATE') THEN
    RAISE EXCEPTION 'wa_credentials must NOT be accessible to anon/authenticated roles';
  END IF;
  IF has_table_privilege('anon', 'public.wa_webhook_events', 'SELECT') THEN
    RAISE EXCEPTION 'wa_webhook_events must NOT be readable by anon';
  END IF;
END $$;
