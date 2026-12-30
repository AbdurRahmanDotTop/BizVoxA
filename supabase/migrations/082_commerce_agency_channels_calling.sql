-- ============================================================================
-- Migration 082: Product Catalogue, Orders, Atomic Stock, Agency Expansion,
-- Multi-Channel Adapters, Gated Calling & Platform Billing Invoices (PRD-P9/P10)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.catalogues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  meta_catalog_id text,
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  catalogue_id uuid REFERENCES public.catalogues(id) ON DELETE SET NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  fulfillment_mode text NOT NULL DEFAULT 'delivery' CHECK (fulfillment_mode IN ('pickup','delivery','digital')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);

CREATE TABLE IF NOT EXISTS public.product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  sku text NOT NULL,
  title text NOT NULL DEFAULT 'Default',
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  track_inventory boolean NOT NULL DEFAULT false,
  stock_qty integer NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, sku),
  FOREIGN KEY (product_id, tenant_id) REFERENCES public.products(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_payment','paid','paid_stock_conflict','processing','fulfilled','cancelled','refund_pending','refunded')),
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
  discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  shipping_minor bigint NOT NULL DEFAULT 0 CHECK (shipping_minor >= 0),
  total_minor bigint NOT NULL CHECK (total_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Immutable line-item price snapshots (never overwritten when product prices change!)
CREATE TABLE IF NOT EXISTS public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  variant_id uuid REFERENCES public.product_variants(id) ON DELETE SET NULL,
  sku_snapshot text NOT NULL,
  name_snapshot text NOT NULL,
  unit_price_minor_snapshot bigint NOT NULL CHECK (unit_price_minor_snapshot >= 0),
  quantity integer NOT NULL CHECK (quantity >= 1),
  line_total_minor bigint NOT NULL CHECK (line_total_minor >= 0)
);

CREATE TABLE IF NOT EXISTS public.inventory_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES public.product_variants(id) ON DELETE CASCADE,
  quantity integer NOT NULL CHECK (quantity >= 1),
  expires_at timestamptz NOT NULL,
  released_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.agency_client_links (
  agency_tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agency_tenant_id, client_tenant_id),
  CHECK (agency_tenant_id <> client_tenant_id)
);

CREATE TABLE IF NOT EXISTS public.agency_branding (
  agency_tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  custom_domain text UNIQUE,
  brand_name text,
  primary_hex text,
  logo_storage_key text
);

CREATE TABLE IF NOT EXISTS public.channel_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('instagram','messenger','telegram','email_inbound')),
  credentials_enc text NOT NULL,
  key_version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'disabled' CHECK (status IN ('disabled','connected','needs_reauth','error')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.call_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  agent_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  duration_seconds integer NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  recording_consent_obtained boolean NOT NULL DEFAULT false,
  outcome text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Platform subscription invoices (STRICTLY separate from tenant customer invoices!)
CREATE TABLE IF NOT EXISTS public.platform_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.subscriptions(id) ON DELETE SET NULL,
  invoice_number text NOT NULL UNIQUE,
  total_minor bigint NOT NULL CHECK (total_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','void')),
  issued_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_invoice_id uuid NOT NULL REFERENCES public.platform_invoices(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  provider_reference text,
  paid_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'catalogues','products','product_variants','orders','order_items',
    'inventory_reservations','agency_client_links','agency_branding',
    'channel_connections','call_logs','platform_invoices','platform_payments'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
  END LOOP;
END $$;

-- Hide credentials_enc on channel_connections
GRANT SELECT (id, tenant_id, channel, status, created_at) ON TABLE public.channel_connections TO authenticated;
CREATE POLICY channel_conn_meta_read ON public.channel_connections FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));

GRANT SELECT ON TABLE public.catalogues, public.products, public.product_variants,
  public.orders, public.call_logs, public.platform_invoices, public.platform_payments TO authenticated;
CREATE POLICY catalogues_read ON public.catalogues FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY products_read ON public.products FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY variants_read ON public.product_variants FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY orders_read ON public.orders FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY call_logs_read ON public.call_logs FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY platform_inv_read ON public.platform_invoices FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id) OR public.has_platform_role('billing_operator'));
CREATE POLICY platform_pay_read ON public.platform_payments FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id) OR public.has_platform_role('billing_operator'));
