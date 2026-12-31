import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { mapCurrencyRow } from '@/lib/currency/global';

const CreateCurrencySchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a 3-letter ISO-4217 code (e.g. USD, INR)'),
  name: z.string().trim().min(2).max(80),
  symbol: z.string().trim().min(1).max(8),
  decimalDigits: z.number().int().min(0).max(4).default(2),
  formatLocale: z.string().trim().min(2).max(16).default('en-US'),
  isActive: z.boolean().default(true),
  isDefault: z.boolean().default(false),
  exchangeRateToBase: z.number().positive().nullable().optional(),
  sortOrder: z.number().int().min(0).max(999).default(50),
});

const PatchCurrencySchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  name: z.string().trim().min(2).max(80).optional(),
  symbol: z.string().trim().min(1).max(8).optional(),
  decimalDigits: z.number().int().min(0).max(4).optional(),
  formatLocale: z.string().trim().min(2).max(16).optional(),
  isActive: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  exchangeRateToBase: z.number().positive().nullable().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
});

/** Lists ALL currencies (active + inactive) for Super Admin management. */
export async function GET() {
  try {
    await requirePlatformRole('billing_operator');
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('currencies')
      .select('*')
      .order('sort_order', { ascending: true })
      .order('code', { ascending: true });
    if (error) return NextResponse.json({ error: 'Could not load currencies' }, { status: 500 });
    const rows = (data ?? []).map((r) => mapCurrencyRow(r as Record<string, unknown>));
    return NextResponse.json({
      data: rows,
      defaultCurrency: rows.find((c) => c.isDefault)?.code ?? 'INR',
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateCurrencySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid currency payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    if (parsed.data.isDefault) {
      await admin.from('currencies').update({ is_default: false }).eq('is_default', true);
    }

    const { data, error } = await admin
      .from('currencies')
      .insert({
        code: parsed.data.code,
        name: parsed.data.name,
        symbol: parsed.data.symbol,
        decimal_digits: parsed.data.decimalDigits,
        format_locale: parsed.data.formatLocale,
        is_active: parsed.data.isDefault ? true : parsed.data.isActive,
        is_default: parsed.data.isDefault,
        exchange_rate_to_base: parsed.data.exchangeRateToBase ?? null,
        sort_order: parsed.data.sortOrder,
      })
      .select('*')
      .single();

    if (error || !data) {
      if (error?.code === '23505') return NextResponse.json({ error: `Currency ${parsed.data.code} already exists.` }, { status: 409 });
      return NextResponse.json({ error: 'Could not create currency' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'currency.created',
      target_type: 'currency',
      target_id: null,
      metadata: { code: data.code, is_default: data.is_default, is_active: data.is_active },
    });

    return NextResponse.json({ ok: true, data: mapCurrencyRow(data as Record<string, unknown>) }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = PatchCurrencySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid currency update payload' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: existing } = await admin.from('currencies').select('*').eq('code', parsed.data.code).maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Currency not found' }, { status: 404 });

    // Prevent deactivating the active default currency!
    if (existing.is_default && parsed.data.isActive === false && parsed.data.isDefault !== true) {
      return NextResponse.json(
        { error: 'Cannot deactivate the default platform currency. Set another currency as default first.' },
        { status: 409 }
      );
    }

    if (parsed.data.isDefault === true) {
      await admin.from('currencies').update({ is_default: false }).eq('is_default', true);
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.symbol !== undefined) patch.symbol = parsed.data.symbol;
    if (parsed.data.decimalDigits !== undefined) patch.decimal_digits = parsed.data.decimalDigits;
    if (parsed.data.formatLocale !== undefined) patch.format_locale = parsed.data.formatLocale;
    if (parsed.data.exchangeRateToBase !== undefined) patch.exchange_rate_to_base = parsed.data.exchangeRateToBase;
    if (parsed.data.sortOrder !== undefined) patch.sort_order = parsed.data.sortOrder;
    if (parsed.data.isDefault === true) {
      patch.is_default = true;
      patch.is_active = true; // default currency must remain active
    } else if (parsed.data.isActive !== undefined) {
      patch.is_active = parsed.data.isActive;
    }

    const { data, error } = await admin.from('currencies').update(patch).eq('code', parsed.data.code).select('*').single();
    if (error || !data) return NextResponse.json({ error: 'Could not update currency' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: parsed.data.isDefault ? 'currency.default_changed' : 'currency.updated',
      target_type: 'currency',
      target_id: null,
      metadata: { code: data.code, is_default: data.is_default, is_active: data.is_active },
    });

    return NextResponse.json({ ok: true, data: mapCurrencyRow(data as Record<string, unknown>) });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const code = (request.nextUrl.searchParams.get('code') ?? '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) return NextResponse.json({ error: 'Invalid currency code' }, { status: 400 });

    const admin = createServiceClient();
    const { data: existing } = await admin.from('currencies').select('code, is_default').eq('code', code).maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Currency not found' }, { status: 404 });
    if (existing.is_default) {
      return NextResponse.json({ error: 'Cannot delete the default platform currency.' }, { status: 409 });
    }

    const { error } = await admin.from('currencies').delete().eq('code', code);
    if (error) {
      return NextResponse.json(
        { error: 'Currency is referenced by existing plan prices — deactivate it instead.' },
        { status: 409 }
      );
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'currency.deleted',
      target_type: 'currency',
      target_id: null,
      metadata: { code },
    });

    return NextResponse.json({ ok: true, deletedCode: code });
  } catch (err) {
    return toErrorResponse(err);
  }
}
