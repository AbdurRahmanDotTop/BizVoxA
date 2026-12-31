// ============================================================
// /api/account
//
//   GET   — current caller's account + role. Any member.
//   PATCH — rename the account.                  Admin+.
//
// Why both verbs share a route file
//   They speak about the same singular resource (the caller's
//   account) and reuse the same `requireRole` plumbing. Splitting
//   them across files would duplicate the `account_id` lookup
//   without buying anything.
// ============================================================

import { NextResponse } from "next/server";

import {
  requireRole,
  getCurrentAccount,
  toErrorResponse,
} from "@/lib/auth/account";
import { createServiceClient } from "@/lib/supabase/service";
import { CURRENCY_COOKIE_NAME } from "@/lib/currency/global";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export async function GET() {
  try {
    const ctx = await getCurrentAccount();
    return NextResponse.json({
      account: ctx.account,
      role: ctx.role,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

const MAX_NAME_LEN = 80;

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole("admin");

    // Per-user limit on admin-class mutations. Bounds accidental
    // abuse (script run in a loop) and a compromised admin session
    // spamming renames. Each admin endpoint keys its own bucket so
    // one route doesn't starve another.
    const limit = checkRateLimit(
      `admin:rename:${ctx.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as
      | { name?: unknown; defaultCurrency?: unknown }
      | null;
    const updates: { name?: string; default_currency?: string } = {};

    if (body && "name" in body && body.name !== undefined) {
      if (typeof body.name !== "string") {
        return NextResponse.json(
          { error: t('account.nameMustBeString') },
          { status: 400 },
        );
      }
      const name = body.name.trim();
      if (name.length === 0) {
        return NextResponse.json(
          { error: t('account.nameEmpty') },
          { status: 400 },
        );
      }
      if (name.length > MAX_NAME_LEN) {
        return NextResponse.json(
          { error: t('account.nameTooLong', { max: MAX_NAME_LEN }) },
          { status: 400 },
        );
      }
      updates.name = name;
    }

    if (body && "defaultCurrency" in body && body.defaultCurrency !== undefined) {
      if (typeof body.defaultCurrency !== "string") {
        return NextResponse.json(
          { error: "defaultCurrency must be a 3-letter ISO currency code." },
          { status: 400 },
        );
      }
      const code = body.defaultCurrency.trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(code)) {
        return NextResponse.json(
          { error: "Currency code must be 3 uppercase letters (e.g. INR, USD)." },
          { status: 400 },
        );
      }
      // Single source of truth: verify currency is active in Super Admin `public.currencies`
      const admin = createServiceClient();
      const { data: curRow } = await admin
        .from("currencies")
        .select("code, is_active")
        .eq("code", code)
        .maybeSingle();
      if (!curRow || !curRow.is_active) {
        return NextResponse.json(
          { error: `Currency "${code}" is not active in Super Admin settings.` },
          { status: 400 },
        );
      }
      updates.default_currency = curRow.code;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(
        { error: "Provide name or defaultCurrency to update." },
        { status: 400 },
      );
    }

    // RLS allows this UPDATE because accounts_update requires
    // `is_account_member(id, 'admin')`, and requireRole already
    // guaranteed the caller is admin+.
    const { data, error } = await ctx.supabase
      .from("accounts")
      .update(updates)
      .eq("id", ctx.accountId)
      .select("id, name, default_currency")
      .single();

    if (error) {
      console.error("[PATCH /api/account] update error:", error);
      return NextResponse.json(
        { error: t('account.updateFailed') },
        { status: 500 },
      );
    }

    const res = NextResponse.json({ account: data });
    if (updates.default_currency) {
      const isHttps =
        request.url.startsWith("https://") ||
        request.headers.get("x-forwarded-proto") === "https";
      res.cookies.set(CURRENCY_COOKIE_NAME, updates.default_currency, {
        path: "/",
        maxAge: 31536000,
        sameSite: "lax",
        secure: isHttps,
        httpOnly: false,
      });
    }
    return res;
  } catch (err) {
    return toErrorResponse(err);
  }
}
