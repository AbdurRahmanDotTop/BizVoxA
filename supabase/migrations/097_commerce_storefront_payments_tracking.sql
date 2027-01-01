-- ============================================================================
-- Migration 097: Complete Catalogue & Orders Ecosystem, Storefront Config,
-- Advance Payments, Fulfillment Tracking, Atomic Inventory RPCs & WA Commerce
-- (Strictly Additive & Backward-Compatible — Zero Existing Data Modified)
-- ============================================================================

-- 1. Products: physical / digital / service items, media, category, duration & payment mode
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS item_type text NOT NULL DEFAULT 'physical'
    CHECK (item_type IN ('physical', 'digital', 'service')),
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS image_url text,
  ADD COLUMN IF NOT EXISTS gallery_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS service_duration_minutes integer
    CHECK (service_duration_minutes IS NULL OR (service_duration_minutes >= 5 AND service_duration_minutes <= 1440)),
  ADD COLUMN IF NOT EXISTS booking_service_id uuid REFERENCES public.booking_services(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_mode text NOT NULL DEFAULT 'online_full'
    CHECK (payment_mode IN ('online_full', 'deposit_fixed', 'deposit_percent', 'offline_allowed', 'pay_later')),
  ADD COLUMN IF NOT EXISTS deposit_value bigint NOT NULL DEFAULT 0
    CHECK (deposit_value >= 0),
  ADD COLUMN IF NOT EXISTS is_featured boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_products_tenant_active_type
  ON public.products (tenant_id, is_active, item_type, sort_order, created_at DESC);

-- 2. Product Variants: optional compare-at price, variant image & updated_at
ALTER TABLE public.product_variants
  ADD COLUMN IF NOT EXISTS compare_at_price_minor bigint
    CHECK (compare_at_price_minor IS NULL OR compare_at_price_minor >= 0),
  ADD COLUMN IF NOT EXISTS image_url text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 3. Orders: human ref, channel, customer metadata, partial/advance payments, fulfillment & tracking
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS order_number text,
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'dashboard'
    CHECK (channel IN ('dashboard', 'store_url', 'qr_code', 'whatsapp', 'api')),
  ADD COLUMN IF NOT EXISTS customer_name text,
  ADD COLUMN IF NOT EXISTS customer_phone_e164 text,
  ADD COLUMN IF NOT EXISTS customer_email text,
  ADD COLUMN IF NOT EXISTS shipping_address text,
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS amount_payable_now_minor bigint NOT NULL DEFAULT 0
    CHECK (amount_payable_now_minor >= 0),
  ADD COLUMN IF NOT EXISTS amount_paid_minor bigint NOT NULL DEFAULT 0
    CHECK (amount_paid_minor >= 0),
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('unpaid', 'pending_verification', 'partial', 'paid', 'refunded', 'failed')),
  ADD COLUMN IF NOT EXISTS fulfillment_status text NOT NULL DEFAULT 'new'
    CHECK (fulfillment_status IN ('new', 'confirmed', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'completed', 'cancelled')),
  ADD COLUMN IF NOT EXISTS tracking_code text,
  ADD COLUMN IF NOT EXISTS tracking_url text,
  ADD COLUMN IF NOT EXISTS public_token_hash text,
  ADD COLUMN IF NOT EXISTS payment_intent_id uuid REFERENCES public.payment_intents(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_order_number_unique
  ON public.orders (order_number)
  WHERE order_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_tenant_created
  ON public.orders (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_tenant_phone
  ON public.orders (tenant_id, customer_phone_e164)
  WHERE customer_phone_e164 IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_public_token_hash
  ON public.orders (public_token_hash)
  WHERE public_token_hash IS NOT NULL;

-- 4. Storefront & Commerce Settings inside existing `tenant_settings` (mirrors `booking_config`)
ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS commerce_config jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 5. Immutable Order Events / Notification Timeline (mirrors `booking_events`)
CREATE TABLE IF NOT EXISTS public.order_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  from_status text,
  to_status text,
  actor_user_id uuid,
  note text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_events_order_created
  ON public.order_events (order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_order_events_tenant_created
  ON public.order_events (tenant_id, created_at DESC);

ALTER TABLE public.order_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS order_events_read ON public.order_events;
CREATE POLICY order_events_read ON public.order_events
  FOR SELECT TO authenticated
  USING (is_tenant_member_active(tenant_id));

GRANT SELECT ON public.order_events TO authenticated;

-- 6. Conversational WhatsApp Commerce Cart & Tracking Sessions (mirrors `wa_booking_sessions`)
CREATE TABLE IF NOT EXISTS public.wa_commerce_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contact_id uuid,
  conversation_id uuid,
  customer_phone_e164 text NOT NULL,
  step text NOT NULL CHECK (step IN ('browse', 'qty', 'cart_review', 'address', 'payment_method', 'completed', 'cancelled')),
  selected_variant_id uuid REFERENCES public.product_variants(id) ON DELETE SET NULL,
  cart_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  shipping_address text,
  customer_name text,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '45 minutes'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wa_commerce_sessions_lookup
  ON public.wa_commerce_sessions (tenant_id, customer_phone_e164, updated_at DESC);

ALTER TABLE public.wa_commerce_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wa_commerce_sessions FROM PUBLIC, anon, authenticated;

-- 7. Ensure missing RLS SELECT policies on existing commerce/booking join tables
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'order_items' AND policyname = 'order_items_read') THEN
    EXECUTE 'CREATE POLICY order_items_read ON public.order_items FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_items.order_id AND is_tenant_member_active(o.tenant_id)))';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'inventory_reservations' AND policyname = 'inventory_reservations_read') THEN
    EXECUTE 'CREATE POLICY inventory_reservations_read ON public.inventory_reservations FOR SELECT TO authenticated USING (is_tenant_member_active(tenant_id))';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'booking_payments' AND policyname = 'booking_payments_read') THEN
    EXECUTE 'CREATE POLICY booking_payments_read ON public.booking_payments FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_payments.booking_id AND is_tenant_member_active(b.tenant_id)))';
  END IF;
END $$;

GRANT SELECT ON public.order_items, public.inventory_reservations, public.booking_payments TO authenticated;

-- 8. Atomic Inventory Reservation & Release RPCs (service_role only — zero race conditions!)
CREATE OR REPLACE FUNCTION public.reserve_order_inventory(
  p_tenant_id uuid,
  p_order_id uuid,
  p_variant_id uuid,
  p_qty integer,
  p_ttl_minutes integer DEFAULT 30
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_track boolean;
  v_updated integer;
BEGIN
  IF p_qty IS NULL OR p_qty < 1 THEN
    RETURN false;
  END IF;

  SELECT track_inventory
    INTO v_track
    FROM public.product_variants
   WHERE id = p_variant_id
     AND tenant_id = p_tenant_id
     AND is_active = true
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_track THEN
    UPDATE public.product_variants
       SET stock_qty = stock_qty - p_qty,
           updated_at = now()
     WHERE id = p_variant_id
       AND tenant_id = p_tenant_id
       AND is_active = true
       AND stock_qty >= p_qty;

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    IF v_updated = 0 THEN
      RETURN false;
    END IF;
  END IF;

  INSERT INTO public.inventory_reservations (
    tenant_id, order_id, variant_id, quantity, expires_at
  ) VALUES (
    p_tenant_id, p_order_id, p_variant_id, p_qty,
    now() + make_interval(mins => GREATEST(5, LEAST(p_ttl_minutes, 1440)))
  );

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_order_inventory(
  p_tenant_id uuid,
  p_order_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rec RECORD;
  v_released integer := 0;
BEGIN
  FOR v_rec IN
    SELECT ir.id, ir.variant_id, ir.quantity, pv.track_inventory
      FROM public.inventory_reservations ir
      JOIN public.product_variants pv ON pv.id = ir.variant_id AND pv.tenant_id = p_tenant_id
     WHERE ir.tenant_id = p_tenant_id
       AND ir.order_id = p_order_id
       AND ir.released_at IS NULL
     FOR UPDATE OF ir
  LOOP
    IF v_rec.track_inventory THEN
      UPDATE public.product_variants
         SET stock_qty = stock_qty + v_rec.quantity,
             updated_at = now()
       WHERE id = v_rec.variant_id
         AND tenant_id = p_tenant_id;
    END IF;

    UPDATE public.inventory_reservations
       SET released_at = now()
     WHERE id = v_rec.id;

    v_released := v_released + 1;
  END LOOP;

  RETURN v_released;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_order_inventory(uuid, uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_order_inventory(uuid, uuid, uuid, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.release_order_inventory(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_order_inventory(uuid, uuid) TO service_role;

-- 9. Public Catalogue Media Bucket (PNG/JPEG/WebP only, 5 MB max, zero SVG XSS)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('catalogue-media', 'catalogue-media', true, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

-- 10. Cross-tenant product booking_service_id integrity guard trigger
CREATE OR REPLACE FUNCTION public.check_product_booking_service_tenant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.booking_service_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.booking_services bs
       WHERE bs.id = NEW.booking_service_id AND bs.tenant_id = NEW.tenant_id
    ) THEN
      RAISE EXCEPTION 'booking_service_id does not belong to the same tenant';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_products_booking_service_tenant ON public.products;
CREATE TRIGGER trg_products_booking_service_tenant
  BEFORE INSERT OR UPDATE OF booking_service_id, tenant_id ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.check_product_booking_service_tenant();
