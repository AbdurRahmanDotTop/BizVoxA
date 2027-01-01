"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import type { EmailOtpType } from "@supabase/supabase-js";
import { CheckCircle2, AlertTriangle, Info, Loader2, XCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  classifyAuthVerifyError,
  isEmailOtpType,
  parseSupabaseError,
  safeNextPath,
  verificationOutcomeToFeedback,
  type VerificationOutcome,
} from "@/lib/auth/callback";
import { BizVoxaLogo } from "@/components/bizvoxa/bizvoxa-logo";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

interface VerifyViewState {
  phase: "verifying" | "done";
  outcome: VerificationOutcome;
  authenticated: boolean;
  destination: string;
  canAccessDashboard: boolean;
  otpType: EmailOtpType;
  detailNote?: string;
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={null}>
      <VerifyEmailPageInner />
    </Suspense>
  );
}

function VerifyEmailPageInner() {
  const searchParams = useSearchParams();
  const startedRef = useRef(false);

  const [state, setState] = useState<VerifyViewState>({
    phase: "verifying",
    outcome: "verified",
    authenticated: false,
    destination: "/login?verified=1",
    canAccessDashboard: false,
    otpType: "signup",
  });
  const [countdown, setCountdown] = useState<number | null>(null);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    const rawType = searchParams.get("type");
    const otpType: EmailOtpType = isEmailOtpType(rawType) ? rawType : "signup";
    const requestedNext = safeNextPath(searchParams.get("next"));
    const tokenHash = searchParams.get("token_hash")?.trim() ?? "";
    const uid = searchParams.get("uid")?.trim() ?? undefined;
    const preStatus = searchParams.get("status")?.trim() ?? "";
    const preAuth = searchParams.get("authenticated") === "1";

    async function run() {
      // Case 1: Server GET /auth/callback already verified & redirected here with exact outcome
      if (
        preStatus === "verified" ||
        preStatus === "already_verified" ||
        preStatus === "expired" ||
        preStatus === "used"
      ) {
        let dest = requestedNext;
        let isAuth = preAuth;
        if (preStatus === "verified" && !preAuth) {
          dest = otpType === "recovery" ? "/reset-password" : "/login?verified=1";
        } else if (preStatus === "already_verified") {
          const supabase = createClient();
          const { data } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
          isAuth = Boolean(data?.user);
          dest = isAuth ? requestedNext : "/login?already_verified=1";
        } else if (preStatus === "expired" || preStatus === "used") {
          dest = otpType === "recovery" ? "/forgot-password" : "/login";
        }
        setState({
          phase: "done",
          outcome: preStatus,
          authenticated: isAuth,
          destination: dest,
          canAccessDashboard: isAuth && requestedNext === "/dashboard",
          otpType,
        });
        return;
      }

      // Case 2: Scanner-safe `?token_hash=...&type=...` → verify via POST /auth/callback
      if (tokenHash) {
        try {
          const res = await fetch("/auth/callback", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              mode: "verify",
              tokenHash,
              type: otpType,
              next: requestedNext,
              uid,
            }),
          });
          const body = (await res.json().catch(() => null)) as {
            ok?: boolean;
            outcome?: VerificationOutcome;
            authenticated?: boolean;
            destination?: string;
            canAccessDashboard?: boolean;
          } | null;

          const outcome: VerificationOutcome = body?.outcome ?? (res.ok ? "verified" : "server_error");
          const authenticated = Boolean(body?.authenticated);
          const destination = safeNextPath(
            body?.destination,
            authenticated ? requestedNext : outcome === "already_verified" ? "/login?already_verified=1" : "/login"
          );
          setState({
            phase: "done",
            outcome,
            authenticated,
            destination,
            canAccessDashboard: Boolean(body?.canAccessDashboard),
            otpType,
          });
        } catch {
          setState({
            phase: "done",
            outcome: "server_error",
            authenticated: false,
            destination: "/login",
            canAccessDashboard: false,
            otpType,
          });
        }
        return;
      }

      // Case 3: Legacy implicit `#access_token=...` or `#error=...` URL fragment
      const hashString = typeof window !== "undefined" ? window.location.hash.replace(/^#/, "") : "";
      const hashParams = new URLSearchParams(hashString);
      const accessToken = hashParams.get("access_token");
      const refreshToken = hashParams.get("refresh_token");
      const hashTypeRaw = hashParams.get("type");
      const effectiveType: EmailOtpType = isEmailOtpType(hashTypeRaw) ? hashTypeRaw : otpType;

      if (accessToken && refreshToken) {
        try {
          const supabase = createClient();
          const { error: setErr } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (typeof window !== "undefined") {
            window.history.replaceState(null, "", window.location.pathname + window.location.search);
          }
          if (setErr) {
            setState({
              phase: "done",
              outcome: classifyAuthVerifyError(setErr.message, { type: effectiveType }),
              authenticated: false,
              destination: effectiveType === "recovery" ? "/forgot-password" : "/login",
              canAccessDashboard: false,
              otpType: effectiveType,
            });
            return;
          }
          const syncRes = await fetch("/auth/callback", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              mode: "sync_session",
              next: requestedNext,
              type: effectiveType,
            }),
          });
          const syncBody = (await syncRes.json().catch(() => null)) as {
            destination?: string;
            canAccessDashboard?: boolean;
          } | null;
          setState({
            phase: "done",
            outcome: "verified",
            authenticated: true,
            destination: safeNextPath(syncBody?.destination, requestedNext),
            canAccessDashboard: Boolean(syncBody?.canAccessDashboard),
            otpType: effectiveType,
          });
        } catch {
          setState({
            phase: "done",
            outcome: "server_error",
            authenticated: false,
            destination: "/login",
            canAccessDashboard: false,
            otpType: effectiveType,
          });
        }
        return;
      }

      // Hash error (e.g. legacy link clicked twice or scanned by email client!)
      const hashErr = parseSupabaseError(hashParams);
      if (hashErr) {
        if (typeof window !== "undefined") {
          window.history.replaceState(null, "", window.location.pathname + window.location.search);
        }
        // Check whether user's email is already verified via active session or uid
        try {
          const stRes = await fetch("/auth/callback", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ mode: "status", uid, type: effectiveType }),
          });
          const stBody = (await stRes.json().catch(() => null)) as {
            outcome?: string;
            authenticated?: boolean;
            destination?: string;
          } | null;
          if (stBody?.outcome === "already_verified" && effectiveType !== "recovery") {
            setState({
              phase: "done",
              outcome: "already_verified",
              authenticated: Boolean(stBody.authenticated),
              destination: safeNextPath(stBody.destination, "/login?already_verified=1"),
              canAccessDashboard: stBody.destination === "/dashboard",
              otpType: effectiveType,
            });
            return;
          }
        } catch {
          // Fall through to honest hashErr classification
        }

        const mappedOutcome: VerificationOutcome =
          hashErr === "link_expired"
            ? "expired"
            : hashErr === "link_used"
              ? "used"
              : hashErr === "email_mismatch"
                ? "email_mismatch"
                : hashErr === "link_server_error"
                  ? "server_error"
                  : "invalid";

        setState({
          phase: "done",
          outcome: mappedOutcome,
          authenticated: false,
          destination: effectiveType === "recovery" ? "/forgot-password" : "/login",
          canAccessDashboard: false,
          otpType: effectiveType,
          detailNote:
            effectiveType !== "recovery" && mappedOutcome === "expired"
              ? "Note: Some email scanners open verification links automatically. Try signing in — if your account is already verified, you can proceed straight to activation or your dashboard."
              : undefined,
        });
        return;
      }

      // No token_hash, no status, no hash fragment at all
      setState({
        phase: "done",
        outcome: "invalid",
        authenticated: false,
        destination: otpType === "recovery" ? "/forgot-password" : "/login",
        canAccessDashboard: false,
        otpType,
      });
    }

    void run();
  }, [searchParams]);

  // Automatic redirect after clear success/already_verified confirmation
  useEffect(() => {
    if (state.phase !== "done") return;
    if (state.outcome !== "verified") return;

    const seconds = state.otpType === "recovery" ? 1 : 3;
    const startTimer = window.setTimeout(() => setCountdown(seconds), 0);
    const interval = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev === null || prev <= 1) {
          window.clearInterval(interval);
          // Full-page navigation ensures fresh Supabase cookies hit server middleware.
          window.location.href = state.destination;
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => {
      window.clearTimeout(startTimer);
      window.clearInterval(interval);
    };
  }, [state]);

  const fb = verificationOutcomeToFeedback(state.outcome, state.otpType);

  const primaryCtaLabel = (() => {
    if (state.outcome === "verified") {
      if (state.otpType === "recovery") return "Set New Password";
      if (!state.authenticated) return "Continue to Login";
      return state.destination === "/onboarding/activate"
        ? "Continue to Onboarding"
        : "Go to Dashboard";
    }
    if (state.outcome === "already_verified") {
      return state.authenticated
        ? state.destination === "/onboarding/activate"
          ? "Continue to Onboarding"
          : "Go to Dashboard"
        : "Sign In";
    }
    if (state.otpType === "recovery") return "Request New Reset Link";
    return "Continue to Sign In";
  })();

  const Icon =
    state.phase === "verifying"
      ? Loader2
      : fb.tone === "success"
        ? CheckCircle2
        : fb.tone === "info"
          ? Info
          : fb.tone === "warning"
            ? AlertTriangle
            : XCircle;

  const iconBoxClass =
    state.phase === "verifying"
      ? "bg-primary/10 text-primary"
      : fb.tone === "success"
        ? "bg-[#E6F4EE] text-[#006B5C]"
        : fb.tone === "info"
          ? "bg-[#EBF1FF] text-[#1D4ED8]"
          : fb.tone === "warning"
            ? "bg-amber-500/15 text-amber-700"
            : "bg-red-500/10 text-red-700";

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-3">
            <BizVoxaLogo variant="full" className="h-8 w-auto" />
          </div>
          <div className={`mb-2 flex h-12 w-12 items-center justify-center rounded-xl ${iconBoxClass}`}>
            <Icon
              className={`h-6 w-6 ${state.phase === "verifying" ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </div>
          <CardTitle className="text-xl text-foreground">
            {state.phase === "verifying"
              ? state.otpType === "recovery"
                ? "Verifying reset link..."
                : "Verifying your email..."
              : fb.title}
          </CardTitle>
          <CardDescription className="text-sm leading-6 text-muted-foreground" role="status" aria-live="polite">
            {state.phase === "verifying"
              ? "Please wait a moment while we confirm your link securely."
              : fb.message}
          </CardDescription>
        </CardHeader>

        {state.phase === "done" && (
          <CardContent className="flex flex-col gap-3">
            {state.detailNote && (
              <p className="rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-xs leading-5 text-muted-foreground">
                {state.detailNote}
              </p>
            )}

            {state.outcome === "verified" && countdown !== null && countdown > 0 && (
              <p className="text-center text-xs text-muted-foreground">
                Redirecting automatically in {countdown}s…
              </p>
            )}

            <Button
              type="button"
              className="h-10 w-full bg-[#006B5C] text-white hover:bg-[#00584B]"
              onClick={() => {
                // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- deliberate full reload so cookies reach middleware
                window.location.href = state.destination;
              }}
            >
              {primaryCtaLabel}
            </Button>

            {state.outcome !== "verified" && state.outcome !== "already_verified" && (
              <Link href={state.otpType === "recovery" ? "/login" : "/signup"}>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {state.otpType === "recovery" ? "Back to Sign In" : "Create a New Account"}
                </Button>
              </Link>
            )}
          </CardContent>
        )}
      </Card>
    </div>
  );
}
