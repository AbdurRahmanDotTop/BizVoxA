"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle,
  Lock,
  Sparkles,
  UsersRound,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  SUPABASE_UNCONFIGURED_MESSAGE,
  isSupabaseConfigured,
} from "@/lib/supabase/config";
import { BizVoxaLogo } from "@/components/bizvoxa/bizvoxa-logo";
import { CurrencySelector } from "@/components/bizvoxa/currency-selector";
import { useGlobalConfig } from "@/components/bizvoxa/global-config-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

interface PlanFeatureItem {
  key: string;
  label: string;
  enabled: boolean;
  limitValue: number | null;
}

interface PlanPriceEntry {
  currencyCode: string;
  monthlyPriceMinor: number | null;
  annualPriceMinor: number | null;
  monthlyLabel: string;
  annualLabel: string;
}

interface SignupPlan {
  id?: string;
  code: string;
  name: string;
  description: string;
  isCustomQuote: boolean;
  highlighted?: boolean;
  quotas: string[];
  pricesByCurrency: Record<string, PlanPriceEntry>;
  liveFeatures?: PlanFeatureItem[];
}

export default function SignupPage() {
  return (
    <Suspense fallback={null}>
      <SignupPageInner />
    </Suspense>
  );
}

function SignupPageInner() {
  const searchParams = useSearchParams();
  const inviteToken = searchParams.get("invite");

  // Preserve team-member invite signup flow cleanly without forcing plan purchase!
  if (inviteToken) {
    return <InviteSignupForm inviteToken={inviteToken} />;
  }
  return (
    <SubscriptionFirstSignup
      preselectedCode={searchParams.get("plan")}
      preselectedInterval={searchParams.get("interval") === "annual" ? "annual" : "monthly"}
      preselectedCurrency={searchParams.get("currency")}
    />
  );
}

function SubscriptionFirstSignup({
  preselectedCode,
  preselectedInterval,
  preselectedCurrency,
}: {
  preselectedCode: string | null;
  preselectedInterval: "monthly" | "annual";
  preselectedCurrency: string | null;
}) {
  const router = useRouter();
  const { selectedCurrency, setSelectedCurrency, currencies } = useGlobalConfig();
  const supabaseConfigured = isSupabaseConfigured();

  const [step, setStep] = useState<1 | 2>(1);
  const [interval, setInterval] = useState<"monthly" | "annual">(preselectedInterval);
  const [plans, setPlans] = useState<SignupPlan[]>([]);
  const [loadingPlans, setLoadingPlans] = useState(true);
  const [selectedPlanId, setSelectedPlanId] = useState<string>("");
  const [userExplicitlyPicked, setUserExplicitlyPicked] = useState(false);

  const [companyName, setCompanyName] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [consentAccepted, setConsentAccepted] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{
    companyName: string;
    planName: string;
    verificationSentVia: string;
    hasSession: boolean;
  } | null>(null);

  // Apply explicit `?currency=` passed from /pricing when valid & active
  useEffect(() => {
    if (!preselectedCurrency) return;
    const upper = preselectedCurrency.toUpperCase();
    if (currencies.some((c) => c.code === upper && c.isActive) && upper !== selectedCurrency) {
      setSelectedCurrency(upper);
    }
  }, [currencies, preselectedCurrency, selectedCurrency, setSelectedCurrency]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      setLoadingPlans(true);
      try {
        const res = await fetch(
          `/api/public/cms/pricing?currency=${encodeURIComponent(selectedCurrency)}`,
          { cache: "no-store" }
        );
        if (!cancelled && res.ok) {
          const body = (await res.json()) as { plans?: SignupPlan[] };
          const list = body.plans ?? [];
          setPlans(list);
          // Only auto-pick when user has NOT explicitly selected a plan yet;
          // explicit `?plan=<code>` from /pricing ALWAYS takes precedence over default!
          setSelectedPlanId((prev) => {
            if (userExplicitlyPicked && prev && list.some((p) => p.id === prev)) return prev;
            if (prev && list.some((p) => p.id === prev)) return prev;
            if (preselectedCode) {
              const explicit = list.find(
                (p) => p.code.toLowerCase() === preselectedCode.toLowerCase() && !p.isCustomQuote && p.id
              );
              if (explicit?.id) return explicit.id;
            }
            const fallback =
              list.find((p) => p.highlighted && !p.isCustomQuote && p.id) ??
              list.find((p) => !p.isCustomQuote && p.id);
            return fallback?.id ?? "";
          });
        }
      } finally {
        if (!cancelled) setLoadingPlans(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [preselectedCode, selectedCurrency, userExplicitlyPicked]);

  const selectedPlan = plans.find((p) => p.id === selectedPlanId);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!supabaseConfigured) {
      setError(SUPABASE_UNCONFIGURED_MESSAGE);
      return;
    }
    if (!selectedPlan?.id) {
      setStep(1);
      setError("Please select a subscription plan before registering.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    if (password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }
    if (!consentAccepted) {
      setError("Please accept the Terms and Privacy Policy to continue.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/register-tenant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          planId: selectedPlan.id,
          billingInterval: interval,
          currency: selectedCurrency,
          companyName,
          fullName,
          email,
          password,
          consentAccepted,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        companyName?: string;
        planName?: string;
        verificationSentVia?: string;
        hasSession?: boolean;
      };
      if (!res.ok) {
        setError(body.error ?? "Could not complete registration.");
        setSubmitting(false);
        return;
      }
      if (body.hasSession) {
        router.push("/onboarding/activate");
        return;
      }
      setDone({
        companyName: body.companyName ?? companyName,
        planName: body.planName ?? selectedPlan.name,
        verificationSentVia: body.verificationSentVia ?? "supabase",
        hasSession: false,
      });
    } catch {
      setError("Network error while creating your workspace.");
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
        <Card className="w-full max-w-lg border-border bg-card">
          <CardHeader className="items-center text-center">
            <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-[#E6F4EE]">
              <CheckCircle className="h-6 w-6 text-[#006B5C]" aria-hidden="true" />
            </div>
            <CardTitle className="text-xl text-foreground">
              Account created — verify email &amp; complete payment
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              We sent a verification link to <strong className="text-foreground">{email}</strong> for{" "}
              <strong className="text-foreground">{done.companyName}</strong> ({done.planName} plan).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ol className="space-y-2 rounded-xl border border-border bg-muted/40 p-4 text-xs text-muted-foreground">
              <li className="flex items-center gap-2 font-semibold text-[#006B5C]">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />1. Subscription plan selected: {done.planName}
              </li>
              <li className="flex items-center gap-2 font-semibold text-[#006B5C]">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />2. Business &amp; user account registered
              </li>
              <li className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />3. Verify your email address via the link we emailed
              </li>
              <li className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />4. Complete subscription payment on the Activation screen
              </li>
              <li className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />5. Dashboard unlocks automatically after both are verified
              </li>
            </ol>
            <Link href="/login" className="block">
              <Button className="w-full bg-[#006B5C] text-white hover:bg-[#00584B]">
                Sign in to Complete Payment &amp; Activation
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background px-4 py-10">
      <div className="mx-auto max-w-6xl space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Link href="/" className="inline-flex items-center">
            <BizVoxaLogo variant="full" className="h-8 w-auto" />
          </Link>
          <div className="flex items-center gap-3">
            <CurrencySelector compact ariaLabel="Subscription pricing currency" />
            <Link href="/login" className="text-sm font-semibold text-[#006B5C] hover:underline">
              Already have an account? Sign in
            </Link>
          </div>
        </div>

        {/* 5-step visual progress bar */}
        <ol
          aria-label="Subscription registration steps"
          className="grid gap-2 sm:grid-cols-5"
        >
          {[
            { num: 1, label: "Choose Plan", active: step === 1, done: step > 1 },
            { num: 2, label: "Business Details", active: step === 2, done: false },
            { num: 3, label: "Complete Payment", active: false, done: false },
            { num: 4, label: "Verify Email", active: false, done: false },
            { num: 5, label: "Activate Account", active: false, done: false },
          ].map((s) => (
            <li
              key={s.num}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold ${
                s.done
                  ? "border-[#006B5C]/40 bg-[#E6F4EE] text-[#00473D]"
                  : s.active
                    ? "border-[#006B5C] bg-card text-foreground shadow-xs"
                    : "border-border bg-card/50 text-muted-foreground"
              }`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                  s.done || s.active ? "bg-[#006B5C] text-white" : "bg-muted text-muted-foreground"
                }`}
              >
                {s.done ? <Check className="h-3 w-3" aria-hidden="true" /> : s.num}
              </span>
              <span className="truncate">{s.label}</span>
            </li>
          ))}
        </ol>

        {error && (
          <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {step === 1 && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-[#006B5C]">
                  Step 1 of 5 · Mandatory Plan Selection
                </p>
                <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
                  Choose your BizVoxa subscription plan
                </h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  Every workspace gets only the features included in its activated plan. Upgrade anytime from Billing.
                </p>
              </div>
              <div className="inline-flex rounded-lg border border-border bg-card p-1">
                <button
                  type="button"
                  onClick={() => setInterval("monthly")}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-semibold ${interval === "monthly" ? "bg-[#006B5C] text-white" : "text-muted-foreground"}`}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  onClick={() => setInterval("annual")}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-semibold ${interval === "annual" ? "bg-[#006B5C] text-white" : "text-muted-foreground"}`}
                >
                  Annual
                </button>
              </div>
            </div>

            {loadingPlans ? (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-72 animate-pulse rounded-2xl border border-border bg-card" />
                ))}
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
                {plans.map((p) => {
                  const priceEntry = p.pricesByCurrency?.[selectedCurrency];
                  const priceLabel = p.isCustomQuote
                    ? "Custom quote"
                    : interval === "annual"
                      ? (priceEntry?.annualLabel ?? `Pending (${selectedCurrency})`)
                      : (priceEntry?.monthlyLabel ?? `Pending (${selectedCurrency})`);
                  const enabledFeatures = (p.liveFeatures ?? []).filter((f) => f.enabled);
                  const isSelected = Boolean(p.id && p.id === selectedPlanId);

                  return (
                    <div
                      key={p.code}
                      className={`flex flex-col rounded-2xl border p-5 transition ${
                        isSelected
                          ? "border-2 border-[#006B5C] bg-[#E6F4EE]/30 shadow-sm"
                          : "border-border bg-card hover:border-[#009F88]/60"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h2 className="text-lg font-extrabold text-foreground">{p.name}</h2>
                        {p.highlighted && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-bold text-[#00473D]">
                            <Sparkles className="h-3 w-3" aria-hidden="true" />Popular
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{p.description}</p>
                      <p className="mt-4 font-mono text-base font-extrabold text-foreground">{priceLabel}</p>
                      <p className="mt-0.5 text-[10px] text-muted-foreground">
                        Third-party Meta, AI &amp; gateway fees separate
                      </p>

                      <ul className="mt-4 flex-1 space-y-1.5 text-xs text-foreground">
                        {enabledFeatures.length > 0
                          ? enabledFeatures.slice(0, 7).map((f) => (
                              <li key={f.key} className="flex items-start gap-1.5">
                                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#006B5C]" aria-hidden="true" />
                                <span>
                                  {f.key.replace(/_/g, " ")}
                                  {f.limitValue !== null ? ` (${f.limitValue.toLocaleString("en-IN")})` : ""}
                                </span>
                              </li>
                            ))
                          : p.quotas.slice(0, 4).map((q) => (
                              <li key={q} className="flex items-start gap-1.5">
                                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#006B5C]" aria-hidden="true" />
                                <span>{q}</span>
                              </li>
                            ))}
                        {enabledFeatures.length > 7 && (
                          <li className="text-[11px] font-semibold text-[#006B5C]">
                            +{enabledFeatures.length - 7} more included modules
                          </li>
                        )}
                      </ul>

                      {p.isCustomQuote ? (
                        <Link
                          href="/contact"
                          className="mt-5 block rounded-lg border border-border px-3 py-2 text-center text-xs font-semibold hover:bg-muted"
                        >
                          Contact Sales
                        </Link>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (p.id) {
                              setUserExplicitlyPicked(true);
                              setSelectedPlanId(p.id);
                              setError(null);
                            }
                          }}
                          disabled={!p.id}
                          className={`mt-5 w-full rounded-lg px-3 py-2 text-xs font-bold transition ${
                            isSelected
                              ? "bg-[#006B5C] text-white"
                              : "border border-border bg-background text-foreground hover:bg-muted"
                          }`}
                        >
                          {isSelected ? "Selected ✓" : `Select ${p.name}`}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card p-4">
              <div className="text-sm text-muted-foreground">
                {selectedPlan ? (
                  <>
                    Selected: <strong className="text-foreground">{selectedPlan.name}</strong> ({interval}, {selectedCurrency})
                  </>
                ) : (
                  "Select a plan above to continue to business registration."
                )}
              </div>
              <Button
                type="button"
                disabled={!selectedPlan?.id}
                onClick={() => {
                  setError(null);
                  setStep(2);
                }}
                className="bg-[#006B5C] text-white hover:bg-[#00584B] disabled:opacity-50"
              >
                Continue to Business Details <ArrowRight className="ml-1.5 h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </section>
        )}

        {step === 2 && selectedPlan && (
          <Card className="mx-auto max-w-xl border-border bg-card">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#006B5C]/30 bg-[#E6F4EE]/50 px-3 py-2 text-xs">
                <span className="font-semibold text-[#00382E]">
                  Selected Plan: <strong>{selectedPlan.name}</strong> · {interval} ({selectedCurrency})
                </span>
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="inline-flex items-center gap-1 font-bold text-[#006B5C] hover:underline"
                >
                  <ArrowLeft className="h-3 w-3" aria-hidden="true" />Change plan
                </button>
              </div>
              <CardTitle className="mt-3 flex items-center gap-2 text-xl text-foreground">
                <Building2 className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
                Enter business &amp; owner details
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                Step 2 of 5 · Payment and email verification follow next before dashboard access unlocks.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="companyName">Company / Business Name</Label>
                  <Input
                    id="companyName"
                    type="text"
                    required
                    minLength={2}
                    placeholder="e.g. Sunrise Dental Care Pvt Ltd"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="fullName">Your Full Name</Label>
                  <Input
                    id="fullName"
                    type="text"
                    required
                    minLength={2}
                    placeholder="e.g. Priya Sharma"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="email">Work Email Address</Label>
                  <Input
                    id="email"
                    type="email"
                    required
                    placeholder="owner@company.in"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="password">Password</Label>
                    <Input
                      id="password"
                      type="password"
                      required
                      minLength={6}
                      placeholder="At least 6 characters"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="confirmPassword">Confirm Password</Label>
                    <Input
                      id="confirmPassword"
                      type="password"
                      required
                      placeholder="Repeat password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                    />
                  </div>
                </div>
                <label className="flex items-start gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={consentAccepted}
                    onChange={(e) => setConsentAccepted(e.target.checked)}
                    className="mt-0.5"
                    required
                  />
                  <span>
                    I agree to BizVoxa&apos;s{" "}
                    <Link href="/terms" className="font-semibold text-[#006B5C] underline">Terms</Link> and{" "}
                    <Link href="/privacy" className="font-semibold text-[#006B5C] underline">Privacy Policy</Link> (DPDP Act 2023).
                  </span>
                </label>

                <Button
                  type="submit"
                  disabled={submitting}
                  className="mt-1 h-10 w-full bg-[#006B5C] text-white hover:bg-[#00584B] disabled:opacity-50"
                >
                  {submitting ? "Creating workspace..." : `Register & Continue to Payment (${selectedPlan.name})`}
                </Button>
              </form>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function InviteSignupForm({ inviteToken }: { inviteToken: string }) {
  const t = useTranslations("SignupPage");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const supabaseConfigured = isSupabaseConfigured();

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!supabaseConfigured) {
      setError(SUPABASE_UNCONFIGURED_MESSAGE);
      return;
    }
    if (password !== confirmPassword) {
      setError(t("passwordsMismatch"));
      return;
    }
    if (password.length < 6) {
      setError(t("passwordTooShort"));
      return;
    }
    setLoading(true);
    const next = `/join/${encodeURIComponent(inviteToken)}`;
    const emailRedirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`;
    const supabase = createClient();
    try {
      const { error: signUpErr } = await supabase.auth.signUp({
        email,
        password,
        options: { data: { full_name: fullName }, emailRedirectTo },
      });
      if (signUpErr) {
        setError(signUpErr.message);
        setLoading(false);
        return;
      }
      setSuccess(true);
    } catch {
      setError("Unable to reach authentication server.");
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <Card className="w-full max-w-md border-border bg-card">
          <CardHeader className="items-center text-center">
            <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
              <CheckCircle className="h-6 w-6 text-primary" />
            </div>
            <CardTitle className="text-xl text-foreground">{t("checkEmailTitle")}</CardTitle>
            <CardDescription className="text-muted-foreground">
              {t.rich("checkEmailDesc", {
                email,
                strong: (chunks) => <span className="text-foreground">{chunks}</span>,
              })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link href={`/login?invite=${encodeURIComponent(inviteToken)}`}>
              <Button variant="outline" className="w-full">
                {t("backToSignIn")}
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <UsersRound className="h-6 w-6 text-primary" />
          </div>
          <CardTitle className="text-xl text-foreground">{t("titleJoin")}</CardTitle>
          <CardDescription className="text-muted-foreground">{t("descJoin")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSignup} className="flex flex-col gap-4">
            {error && (
              <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
                {error}
              </div>
            )}
            <div className="flex flex-col gap-2">
              <Label htmlFor="fullName">{t("fullNameLabel")}</Label>
              <Input id="fullName" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="email">{t("emailLabel")}</Label>
              <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">{t("passwordLabel")}</Label>
              <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="confirmPassword">{t("confirmPasswordLabel")}</Label>
              <Input id="confirmPassword" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required />
            </div>
            <Button type="submit" disabled={loading} className="mt-2 h-10 w-full bg-[#006B5C] text-white hover:bg-[#00584B]">
              {loading ? t("creating") : t("submit")}
            </Button>
          </form>
          <p className="mt-6 text-center text-sm text-muted-foreground">
            {t("haveAccount")}{" "}
            <Link href={`/login?invite=${encodeURIComponent(inviteToken)}`} className="text-[#006B5C] hover:underline">
              {t("signIn")}
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
