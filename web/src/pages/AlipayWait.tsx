import { buttonClasses } from "@usememos/ui";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { setAccessToken } from "@/auth-state";
import { useAuth } from "@/contexts/AuthContext";
import useNavigateTo from "@/hooks/useNavigateTo";
import { ROUTES } from "@/router/routes";
import {
  type AlipayMobileStoredAttempt,
  buildAlipayAppSchemeURL,
  claimAlipayMobileAttempt,
  clearAlipayMobileAttempt,
  getAlipayMobileAttemptStatus,
  loadAlipayMobileAttempt,
} from "@/utils/alipay-mobile";
import { buildAuthRoute, getSafeRedirectPath } from "@/utils/auth-redirect";
import { useTranslate } from "@/utils/i18n";

type WaitPhase = "missing" | "waiting" | "claiming" | "done" | "error";

const AlipayWait = () => {
  const t = useTranslate();
  const navigateTo = useNavigateTo();
  const { initialize } = useAuth();
  const [attempt, setAttempt] = useState<AlipayMobileStoredAttempt | null>(null);
  const [phase, setPhase] = useState<WaitPhase>("waiting");
  const [errorMessage, setErrorMessage] = useState("");
  const claimingRef = useRef(false);
  const finishedRef = useRef(false);
  const stoppedRef = useRef(false);

  useEffect(() => {
    const stored = loadAlipayMobileAttempt();
    if (!stored) {
      setPhase("missing");
      return;
    }
    setAttempt(stored);
  }, []);

  useEffect(() => {
    if (!attempt) {
      return;
    }
    let cancelled = false;
    const poll = async () => {
      if (cancelled || claimingRef.current || finishedRef.current || stoppedRef.current) {
        return;
      }
      try {
        const status = await getAlipayMobileAttemptStatus(attempt.attemptId);
        if (cancelled || finishedRef.current || stoppedRef.current) {
          return;
        }
        if (status.status === "confirmed" || status.status === "claimed") {
          if (claimingRef.current || finishedRef.current) {
            return;
          }
          claimingRef.current = true;
          setPhase("claiming");
          // Do not treat the "claiming" re-render as a cancellation. That phase
          // change used to restart this effect, mark the in-flight claim cancelled,
          // and skip navigation after the server had already signed the user in.
          const claimed = await claimAlipayMobileAttempt(attempt.attemptId, attempt.claimSecret, attempt.flowMode === "link");
          if (claimed.accessToken) {
            setAccessToken(claimed.accessToken, claimed.accessTokenExpireTime ? new Date(claimed.accessTokenExpireTime) : undefined);
          }
          clearAlipayMobileAttempt();
          finishedRef.current = true;
          setPhase("done");
          await initialize();
          navigateTo(getSafeRedirectPath(attempt.returnUrl || claimed.returnUrl) ?? ROUTES.HOME);
          return;
        }
      } catch (error) {
        claimingRef.current = false;
        if (cancelled) {
          return;
        }
        // Keep polling on transient errors; only hard-fail when the attempt is gone.
        const message = error instanceof Error ? error.message : t("error.authenticate-failed");
        if (/not found|expired/i.test(message)) {
          stoppedRef.current = true;
          setPhase("error");
          setErrorMessage(message);
          clearAlipayMobileAttempt();
        }
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    // Returning from the Alipay tab/app: check right away instead of waiting for the next tick.
    const pollIfVisible = () => {
      if (document.visibilityState !== "hidden") {
        void poll();
      }
    };
    document.addEventListener("visibilitychange", pollIfVisible);
    window.addEventListener("pageshow", pollIfVisible);
    window.addEventListener("focus", pollIfVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", pollIfVisible);
      window.removeEventListener("pageshow", pollIfVisible);
      window.removeEventListener("focus", pollIfVisible);
    };
  }, [attempt, initialize, navigateTo, t]);

  // This tab must stay on the waiting page, so nothing navigates to Alipay on load.
  // The primary link uses the alipays:// app scheme in this tab: it hands off to the Alipay app
  // instead of loading an https page, so this waiting page stays put. The ds.alipay.com https
  // fallback would replace this page if opened here, so it opens in a new tab.
  const schemeUrl = attempt?.authorizeUrl
    ? buildAlipayAppSchemeURL(attempt.authorizeUrl)
    : attempt?.launchUrl
      ? new URL(attempt.launchUrl, window.location.href).searchParams.get("scheme") || undefined
      : undefined;

  if (phase === "missing") {
    return (
      <div className="p-4 py-24 w-full h-full flex flex-col justify-center items-center gap-4">
        <div className="max-w-lg text-center mu-body opacity-80" role="alert">
          {t("auth.alipay-wait-missing")}
        </div>
        <Link to={buildAuthRoute({ autoSignIn: false })} className="mu-body text-mu-accent hover:underline">
          {t("auth.back-to-sign-in")}
        </Link>
      </div>
    );
  }

  const canOpen = Boolean(attempt) && phase !== "claiming" && phase !== "error";

  return (
    <div className="p-4 py-24 w-full h-full flex flex-col justify-center items-center gap-4">
      <div className="max-w-lg w-full flex flex-col items-center gap-3 text-center">
        <h1 className="mu-title text-mu-ink">{t("auth.alipay-wait-title")}</h1>
        <p className="mu-body text-mu-ink-muted whitespace-pre-wrap">{t("auth.alipay-wait-description")}</p>
        {attempt?.confirmationCode ? (
          <div className="rounded-lg border border-mu-border bg-mu-bg-soft px-6 py-4">
            <div className="mu-caption text-mu-ink-muted mb-1">{t("auth.alipay-wait-code-label")}</div>
            <div className="font-mono text-2xl tracking-[0.3em] text-mu-ink" data-testid="alipay-confirmation-code">
              {attempt.confirmationCode}
            </div>
          </div>
        ) : null}
        {phase === "error" ? (
          <div className="mu-body text-mu-danger whitespace-pre-wrap" role="alert">
            {errorMessage || t("error.authenticate-failed")}
          </div>
        ) : (
          <p className="mu-caption text-mu-ink-muted">
            {phase === "claiming" ? t("auth.alipay-wait-claiming") : t("auth.alipay-wait-polling")}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
          {canOpen && schemeUrl ? (
            <a href={schemeUrl} className={buttonClasses({ variant: "neutral" })} data-testid="alipay-open-link">
              {t("auth.alipay-open")}
            </a>
          ) : (
            <span className={buttonClasses({ variant: "neutral" })} aria-disabled="true">
              {t("auth.alipay-open")}
            </span>
          )}
          <Link to={buildAuthRoute({ autoSignIn: false, redirect: attempt?.returnUrl })} className="mu-body text-mu-accent hover:underline">
            {t("auth.back-to-sign-in")}
          </Link>
        </div>
        {canOpen && attempt?.launchUrl ? (
          <a
            href={attempt.launchUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mu-caption text-mu-ink-muted hover:underline"
            data-testid="alipay-open-fallback-link"
          >
            {t("auth.alipay-open-fallback")}
          </a>
        ) : null}
      </div>
    </div>
  );
};

export default AlipayWait;
