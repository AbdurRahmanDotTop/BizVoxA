"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { parseSupabaseError } from "@/lib/auth/callback";
import {
  SUPABASE_UNCONFIGURED_MESSAGE,
  isSupabaseConfigured,
} from "@/lib/supabase/config";
import { BizVoxaLogo } from "@/components/bizvoxa/bizvoxa-logo";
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
import { UsersRound } from "lucide-react";

// `useSearchParams` opts the component out of static prerendering
// unless it sits under a Suspense boundary. We split the form into
// a child component so the outer page can prerender the chrome
// (background, card frame) while the form hydrates with the query
// string on the client.
export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageInner />
    </Suspense>
  );
}

function LoginPageInner() {
  const searchParams = useSearchParams();
  // Forwarded from `/join/<token>` when the visitor already has an
  // account. After a successful sign-in we send them to the join
  // page to accept rather than to /dashboard.
  const inviteToken = searchParams.get("invite");
  const t = useTranslations("LoginPage");
  // Set by /auth/callback or /auth/verify — show distinct, honest feedback
  // banners for verified, already verified, expired, used, email mismatch, and server errors.
  const verifiedParam = searchParams.get("verified");
  const alreadyVerifiedParam = searchParams.get("already_verified");
  const linkError = searchParams.get("error");
  const [hashError, setHashError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !window.location.hash) return;
    const hp = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const parsedErr = parseSupabaseError(hp);
    if (parsedErr) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      queueMicrotask(() => setHashError(parsedErr));
    }
  }, []);

  const effectiveLinkError = hashError ?? linkError;
  const linkBanner: { tone: "success" | "info" | "warning" | "error"; text: string } | null =
    verifiedParam === "1"
      ? {
          tone: "success",
          text: "Your email address has been successfully verified! Sign in below to continue.",
        }
      : alreadyVerifiedParam === "1"
        ? {
            tone: "info",
            text: "Your email address is already verified. You can safely sign in to your account.",
          }
        : effectiveLinkError === "link_expired"
          ? { tone: "warning", text: t("linkExpired") }
          : effectiveLinkError === "link_used"
            ? {
                tone: "warning",
                text: "This verification token has already been used. If your email is already confirmed, sign in below — otherwise resend the email.",
              }
            : effectiveLinkError === "email_mismatch"
              ? {
                  tone: "error",
                  text: "This verification link does not match the registered email address.",
                }
              : effectiveLinkError === "link_server_error"
                ? {
                    tone: "error",
                    text: "Temporary server or network error while verifying your link. Please try again in a moment.",
                  }
                : effectiveLinkError === "link_invalid"
                  ? { tone: "warning", text: t("linkInvalid") }
                  : null;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const supabaseConfigured = isSupabaseConfigured();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!supabaseConfigured) {
      setError(SUPABASE_UNCONFIGURED_MESSAGE);
      return;
    }

    setLoading(true);
    const supabase = createClient();

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) {
        setError(error.message);
        setLoading(false);
        return;
      }
    } catch {
      setError(
        "Unable to reach the authentication server. Verify NEXT_PUBLIC_SUPABASE_URL and your internet connection."
      );
      setLoading(false);
      return;
    }

    // Full-page navigation (not router.push) so the browser issues a
    // fresh top-level request that carries the just-written Supabase
    // auth cookies to the middleware gating /dashboard. A soft
    // client-side navigation can reach the protected route before the
    // server observes the new session, so the middleware bounces it
    // back to /login — which looks like the page "just refreshing"
    // instead of signing in (issue #365). Mirrors the deliberate full
    // reload the invite-accept flow already uses in join/[token].
    const destination = inviteToken
      ? `/join/${encodeURIComponent(inviteToken)}`
      : "/dashboard";
    window.location.href = destination;
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            {inviteToken ? (
              <UsersRound className="h-6 w-6 text-primary" />
            ) : (
              <BizVoxaLogo variant="icon" className="h-8 w-8" />
            )}
          </div>
          <CardTitle className="text-xl text-foreground">
            {inviteToken ? t('titleAccept') : t('titleWelcome')}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {inviteToken
              ? t('descAccept')
              : t('descWelcome')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleLogin} className="flex flex-col gap-4">
            {!supabaseConfigured && (
              <div
                role="status"
                className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-300"
              >
                {SUPABASE_UNCONFIGURED_MESSAGE}
              </div>
            )}
            {linkBanner && !error && (
              <div
                role="status"
                aria-live="polite"
                className={
                  linkBanner.tone === "success"
                    ? "rounded-lg border border-[#006B5C]/25 bg-[#E6F4EE] px-4 py-3 text-sm text-[#00473D]"
                    : linkBanner.tone === "info"
                      ? "rounded-lg border border-[#4F7DFF]/25 bg-[#EBF1FF] px-4 py-3 text-sm text-[#1D4ED8]"
                      : linkBanner.tone === "error"
                        ? "rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-400"
                        : "rounded-lg border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-300"
                }
              >
                {linkBanner.text}
              </div>
            )}
            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-400"
              >
                {error}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Label htmlFor="email" className="text-muted-foreground">
                {t('emailLabel')}
              </Label>
              <Input
                id="email"
                type="email"
                placeholder={t('emailPlaceholder')}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="password" className="text-muted-foreground">
                {t('passwordLabel')}
              </Label>
              <Input
                id="password"
                type="password"
                placeholder={t('passwordPlaceholder')}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
              {/* Below the input so Tab goes email -> password -> link. */}
              <Link
                href="/forgot-password"
                className="self-end text-sm text-primary hover:text-primary/80"
              >
                {t('forgotPassword')}
              </Link>
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="mt-2 h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {loading ? t('signingIn') : t('signIn')}
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            {t('noAccount')}{" "}
            <Link
              href={
                inviteToken
                  ? `/signup?invite=${encodeURIComponent(inviteToken)}`
                  : "/signup"
              }
              className="text-primary hover:text-primary/80"
            >
              {t('createAccount')}
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
