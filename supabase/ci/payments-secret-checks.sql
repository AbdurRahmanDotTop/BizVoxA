-- CI verification checks for Migration 081 (Payments secret hiding & append-only)
DO $$
BEGIN
  IF has_column_privilege('authenticated', 'public.payment_provider_connections', 'key_secret_enc', 'SELECT')
     OR has_column_privilege('authenticated', 'public.payment_provider_connections', 'webhook_secret_enc', 'SELECT')
     OR has_column_privilege('anon', 'public.payment_provider_connections', 'key_id_enc', 'SELECT') THEN
    RAISE EXCEPTION 'payment_provider_connections secrets must NOT be readable by client roles';
  END IF;
  IF has_table_privilege('anon', 'public.payment_webhook_events', 'SELECT')
     OR has_table_privilege('authenticated', 'public.payment_webhook_events', 'DELETE') THEN
    RAISE EXCEPTION 'payment_webhook_events must be service-role append-only';
  END IF;
END $$;
