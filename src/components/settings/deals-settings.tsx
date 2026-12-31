"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Coins, Loader2 } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { useGlobalConfig } from "@/components/bizvoxa/global-config-provider";
import { formatMajorAmount } from "@/lib/currency/global";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { useTranslations } from "next-intl";
import { SettingsPanelHead } from "./settings-panel-head";

/**
 * Deals settings — account-wide default currency.
 *
 * One currency per account (issue #218): the chosen code seeds new
 * deals and formats every aggregated total. Existing deals keep their
 * own saved currency. Writes go through `PATCH /api/account` (validated
 * strictly against active Super Admin currencies in `public.currencies`)
 * and immediately update the global currency context & cookie.
 */
export function DealsSettings() {
  const {
    accountId,
    canEditSettings,
    profileLoading,
    refreshProfile,
  } = useAuth();
  const { currencies, selectedCurrency, setSelectedCurrency } = useGlobalConfig();
  const activeCurrencies = currencies.filter((c) => c.isActive);

  const [selected, setSelected] = useState(selectedCurrency);
  const [saving, setSaving] = useState(false);
  const t = useTranslations("Settings.deals");

  useEffect(() => {
    setSelected(selectedCurrency);
  }, [selectedCurrency]);

  const dirty = selected !== selectedCurrency;

  async function handleSave() {
    if (!accountId || !dirty) return;
    setSaving(true);
    try {
      const res = await fetch("/api/account", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaultCurrency: selected }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(body.error ?? t("saveFailed"));
        return;
      }
      setSelectedCurrency(selected);
      await refreshProfile();
      toast.success(t("saveSuccess"));
    } catch {
      toast.error(t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="max-w-2xl animate-in fade-in-50 duration-200">
      <SettingsPanelHead
        title={t("title")}
        description={t("description")}
      />
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <Coins className="size-4 text-primary" />
            {t("defaultCurrency")}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {t("defaultCurrencyDesc")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-2 sm:max-w-xs">
            <Label className="text-muted-foreground">{t("currencyLabel")}</Label>
            <select
              aria-label={t("currencyLabel")}
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
              disabled={!canEditSettings || profileLoading}
              className="h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60"
            >
              {activeCurrencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} · {c.symbol} — {c.name}
                </option>
              ))}
            </select>
            <p className="font-mono text-xs text-muted-foreground">
              Preview: <span className="font-semibold text-foreground">{formatMajorAmount(12500, selected, currencies)}</span>
            </p>
            {!canEditSettings && (
              <p className="text-xs text-muted-foreground">
                {t("adminOnlyHint")}
              </p>
            )}
          </div>

          {canEditSettings && (
            <Button
              onClick={handleSave}
              disabled={saving || !dirty}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {saving ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("saving")}
                </>
              ) : (
                t("save")
              )}
            </Button>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
