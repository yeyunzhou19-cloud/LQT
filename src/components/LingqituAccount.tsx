import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { LogOut } from "lucide-react";
import { useBottomFollowResize, BOTTOM_FOLLOW_THRESHOLD } from "@/lib/bottom-follow";
import { ChatMarkdown } from "./ChatMarkdown";
import { JumpToLatestButton } from "./JumpToLatestButton";
import {
  fetchLingqituBoard,
  fetchLingqituMe,
  fetchLingqituOrder,
  LINGQITU_SITE_ORIGIN,
  lingqituUserId,
  packageTurns,
  paymentsOpenFrom,
  startLingqituCheckout,
  type LingqituChatTurn,
  type LingqituPackage,
  type LingqituQuota,
} from "../../shared/lingqitu-service";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import {
  completeLingqituChat,
  loadLingqituArchive,
  handLingqituSessionToServer,
  lingqituPayOrigin,
  readLingqituClientId,
  readLingqituEmail,
  readLingqituOrder,
  readLingqituSession,
  readLingqituUserId,
  rememberLingqituEmail,
  rememberLingqituOrder,
  rememberLingqituSession,
  rememberLingqituUserId,
  signOutOfLingqitu,
} from "@/lib/lingqitu-chat";
import { rememberAccountDesktopId, readAccountDesktopId } from "@/lib/account-screen";
import { chatAccountUnpaid, hostedChatBlocked, notePaymentGate, paymentGateAnswered, paymentGateSnapshot, resetPaymentGate, subscribePaymentGate } from "@/lib/chat-payment-gate";
import { localExecutionSessionAction } from "@/lib/local-execution-session";
import { LINGQITU_PAID, LINGQITU_QUOTA_CHANGED } from "./LingqituQuotaNotice";

const TOKEN = /^[a-f0-9]{64}$/i;
export const LINGQITU_TERMS_URL = `${LINGQITU_SITE_ORIGIN}/terms/`;
export const LINGQITU_PRIVACY_URL = `${LINGQITU_SITE_ORIGIN}/privacy/`;

async function post(path: string, body: Record<string, string | boolean>): Promise<{ ok?: boolean; token?: string; message?: string; user?: { id?: string } }> {
  const response = await fetch(`${lingqituPayOrigin()}${path}`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return await response.json() as { ok?: boolean; token?: string; message?: string; user?: { id?: string } };
}

/** Reads the account service after sign-in. Chat waits until this answers, and a missing answer is not labeled unpaid. */
export function PaymentGateSync() {
  useEffect(() => {
    let live = true;
    const load = () => {
      const token = readLingqituSession();
      if (!token) {
        if (live) resetPaymentGate();
        return;
      }
      void fetchLingqituBoard(lingqituPayOrigin(), token).then((board) => {
        if (!live) return;
        if (!board) resetPaymentGate();
        else notePaymentGate({ paid: board.paid, quota: board.quota });
      }).catch(() => { if (live) resetPaymentGate(); });
    };
    load();
    window.addEventListener(LINGQITU_QUOTA_CHANGED, load);
    window.addEventListener(LINGQITU_PAID, load);
    return () => {
      live = false;
      window.removeEventListener(LINGQITU_QUOTA_CHANGED, load);
      window.removeEventListener(LINGQITU_PAID, load);
    };
  }, []);
  return null;
}

/** Resumes local control only for a signed-in paid session, and stops it when that session is gone. */
export function LocalExecutionSessionSync() {
  const resumed = useRef(false);
  useEffect(() => {
    let live = true;
    let generation = 0;
    const apply = () => {
      const action = localExecutionSessionAction({
        session: readLingqituSession(),
        account: paymentGateSnapshot(),
        resumedThisPage: resumed.current,
      });
      if (action === "wait") return;
      const mine = ++generation;
      const bridge = window.ogb?.localControl;
      if (action === "halt") {
        resumed.current = false;
        void bridge?.halt?.()?.catch(() => undefined);
        return;
      }
      void bridge?.resume?.()?.then(() => {
        if (live && mine === generation) resumed.current = true;
      }, () => undefined);
    };
    apply();
    const stop = subscribePaymentGate(apply);
    window.addEventListener(LINGQITU_QUOTA_CHANGED, apply);
    window.addEventListener(LINGQITU_PAID, apply);
    return () => {
      live = false;
      stop();
      window.removeEventListener(LINGQITU_QUOTA_CHANGED, apply);
      window.removeEventListener(LINGQITU_PAID, apply);
    };
  }, []);
  return null;
}

export function LingqituSessionGate({ children }: { children: ReactNode }) {
  const [token, setToken] = useState(readLingqituSession);
  useEffect(() => handLingqituSessionToServer(), []);
  if (token) return children;
  return <LingqituGate onSession={(next) => { rememberLingqituSession(next); setToken(next); }} />;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-4 block text-[13px] font-medium text-ink">
      {label}
      {children}
    </label>
  );
}

const boxClass = "rounded-xl border border-hairline bg-inset px-3 py-2.5 text-[15px] text-ink outline-none focus:border-focus";
const inputClass = `mt-1.5 w-full ${boxClass}`;
const linkClass = "text-accent-text underline-offset-2 hover:underline";

/** https://vgyryo.com/app/ signs in with email and password only. Phone + code is the local sidecar, not a production contract. */
const PHONE_ON_SIDECAR = import.meta.env.DEV;

const RESEND_SECONDS = 60;

type EmailStage = "register" | "login" | "reset";

const SUBMIT_PATH: Record<EmailStage, string> = { register: "/api/auth/register", login: "/api/auth/login", reset: "/api/auth/reset" };
const SUBMIT_LABEL: Record<EmailStage, Parameters<typeof t>[0]> = { register: "lingqitu.gate.register", login: "lingqitu.gate.login", reset: "lingqitu.gate.resetSubmit" };

function useCountdown(): [number, () => void] {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return [left, () => setLeft(RESEND_SECONDS)];
}

function StageTabs({ stage, onPick, disabled }: { stage: EmailStage; onPick: (next: EmailStage) => void; disabled: boolean }) {
  return (
    <div role="tablist" aria-label={t("lingqitu.gate.tabs")} className="mt-6 grid grid-cols-2 gap-1 rounded-full bg-inset p-1">
      {(["login", "register"] as const).map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={stage === id}
          disabled={disabled}
          onClick={() => onPick(id)}
          className={cn(
            "rounded-full py-1.5 text-[14px] transition-colors",
            stage === id ? "bg-accent font-medium text-accent-ink" : "text-ink-secondary hover:text-ink",
          )}
        >
          {t(id === "login" ? "lingqitu.gate.login" : "lingqitu.gate.register")}
        </button>
      ))}
    </div>
  );
}

export function LingqituGate({ onSession }: { onSession: (token: string) => void }) {
  const remembered = readLingqituEmail();
  const [mode, setMode] = useState<"email" | "phone">("email");
  const [email, setEmail] = useState(remembered);
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [stage, setStage] = useState<EmailStage>(remembered ? "login" : "register");
  const [note, setNote] = useState("");
  const [sent, setSent] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const requestInFlight = useRef(false);
  const locked = busy || sending;
  const [resendIn, startCountdown] = useCountdown();

  const goTo = (next: EmailStage) => {
    if (requestInFlight.current) return;
    setStage(next);
    setCode("");
    setNote("");
    setSent("");
  };

  const sendCode = async () => {
    if (requestInFlight.current || stage === "login" || resendIn > 0 || !email.includes("@")) return;
    requestInFlight.current = true;
    setSending(true);
    setNote("");
    setSent("");
    const result = await post("/api/auth/email-code", { email, purpose: stage }).catch(() => null);
    requestInFlight.current = false;
    setSending(false);
    if (result?.ok) {
      setSent(t("lingqitu.gate.codeSent"));
      startCountdown();
      return;
    }
    setNote(result?.message || t("lingqitu.gate.network"));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (requestInFlight.current) return;
    setNote("");
    if (mode === "email" && stage === "register" && !agreed) {
      setNote(t("lingqitu.gate.agreeFirst"));
      return;
    }
    requestInFlight.current = true;
    setBusy(true);
    const body: Record<string, string | boolean> = stage === "login" ? { email, password } : stage === "register" ? { email, password, code, agreed: true } : { email, password, code };
    const result = mode === "phone"
      ? await post("/api/auth/code", { phone, code }).catch(() => null)
      : await post(SUBMIT_PATH[stage], body).catch(() => null);
    requestInFlight.current = false;
    setBusy(false);
    if (result?.ok && result.token && TOKEN.test(result.token)) {
      const accountId = lingqituUserId(result);
      if (accountId) rememberLingqituUserId(accountId);
      if (mode === "email") rememberLingqituEmail(email);
      onSession(result.token);
      return;
    }
    setNote(mode === "email" && stage === "login" && result?.ok === false ? t("lingqitu.gate.wrongLogin") : result?.message || t("lingqitu.gate.network"));
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-app px-4 py-10 text-ink">
      <form onSubmit={(event) => void submit(event)} className="w-full max-w-[400px] rounded-3xl border border-hairline/60 bg-card p-7">
        <img src="/app-icon-512.png" alt="" width={64} height={64} className="mx-auto size-16 rounded-full" />
        <h1 className="mt-3 text-center text-[24px] font-semibold">{t("lingqitu.gate.title")}</h1>
        <p className="mt-1.5 text-center text-[14px] leading-relaxed text-ink-secondary">{t("lingqitu.gate.lead")}</p>
        {PHONE_ON_SIDECAR && (
          <div className="mt-4 flex justify-center gap-2">
            <button type="button" className="rounded-full bg-raised px-3 py-1 text-[13px]" disabled={locked} onClick={() => setMode("email")}>{t("lingqitu.gate.emailMode")}</button>
            <button type="button" className="rounded-full bg-raised px-3 py-1 text-[13px]" disabled={locked} onClick={() => setMode("phone")}>{t("lingqitu.gate.phoneMode")}</button>
          </div>
        )}
        {mode === "email" ? (
          <>
            {stage === "reset"
              ? <h2 className="mt-6 text-[16px] font-semibold">{t("lingqitu.gate.resetTitle")}</h2>
              : <StageTabs stage={stage} onPick={goTo} disabled={locked} />}
            <Field label={t("lingqitu.gate.email")}>
              <input className={inputClass} type="email" autoComplete="username" required disabled={locked} value={email} onChange={(event) => setEmail(event.target.value)} />
            </Field>
            {stage !== "login" && (
              <Field label={t("lingqitu.gate.emailCode")}>
                <span className="mt-1.5 flex gap-2">
                  <input className={`${boxClass} min-w-0 flex-1`} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required disabled={locked} value={code} onChange={(event) => setCode(event.target.value)} />
                  <button type="button" disabled={locked || resendIn > 0 || !email.includes("@")} className="ui-button ui-button-md shrink-0 rounded-xl px-3 disabled:opacity-50" onClick={() => void sendCode()}>
                    {resendIn > 0 ? t("lingqitu.gate.resendIn", { seconds: String(resendIn) }) : t("lingqitu.gate.sendCode")}
                  </button>
                </span>
              </Field>
            )}
            <Field label={stage === "login" ? t("lingqitu.gate.password") : t("lingqitu.gate.newPassword")}>
              <input className={inputClass} type="password" autoComplete={stage === "login" ? "current-password" : "new-password"} minLength={stage === "login" ? undefined : 8} required disabled={locked} value={password} onChange={(event) => setPassword(event.target.value)} />
            </Field>
            {sent && <p role="status" className="mt-2 text-[13px] text-ink-secondary">{sent}</p>}
            {stage === "register" && (
              <label className="mt-4 flex items-start gap-2.5 text-[13px] leading-relaxed text-ink-secondary">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]" checked={agreed} disabled={locked} onChange={(event) => setAgreed(event.target.checked)} />
                <span>
                  {t("lingqitu.gate.agreeBefore")}
                  <a className={linkClass} href={LINGQITU_TERMS_URL} target="_blank" rel="noreferrer">{t("lingqitu.gate.terms")}</a>
                  {t("lingqitu.gate.agreeAnd")}
                  <a className={linkClass} href={LINGQITU_PRIVACY_URL} target="_blank" rel="noreferrer">{t("lingqitu.gate.privacy")}</a>
                  {t("lingqitu.gate.agreeAfter")}
                </span>
              </label>
            )}
          </>
        ) : (
          <>
            <Field label={t("lingqitu.gate.phone")}>
              <input className={inputClass} inputMode="numeric" pattern="1\d{10}" required disabled={locked} value={phone} onChange={(event) => setPhone(event.target.value)} />
            </Field>
            <Field label={t("lingqitu.gate.code")}>
              <input className={inputClass} inputMode="numeric" pattern="\d{6}" required disabled={locked} value={code} onChange={(event) => setCode(event.target.value)} />
            </Field>
          </>
        )}
        <button type="submit" disabled={locked} aria-busy={busy} className="ui-button ui-button-lg ui-button-primary mt-5 w-full rounded-full text-[15px] disabled:opacity-60">
          {mode === "phone" ? t("lingqitu.gate.phoneLogin") : t(SUBMIT_LABEL[stage])}
        </button>
        {note && <p role="alert" className="mt-3 text-center text-[13px] text-danger">{note}</p>}
        {mode === "email" && (
          <div className="mt-4 flex justify-center text-[13px]">
            {stage === "login" && <button type="button" className={linkClass} disabled={locked} onClick={() => goTo("reset")}>{t("lingqitu.gate.forgot")}</button>}
            {stage === "reset" && <button type="button" className={linkClass} disabled={locked} onClick={() => goTo("login")}>{t("lingqitu.gate.backToLogin")}</button>}
            {stage === "register" && <span className="text-ink-tertiary">{t("lingqitu.gate.free")}</span>}
          </div>
        )}
      </form>
    </main>
  );
}

function quotaLine(quota: LingqituQuota): string {
  if (typeof quota.total === "number" && quota.total > 0) {
    return t("lingqitu.account.purchased", { total: String(quota.total) });
  }
  if (quota.turns === 0) return t("lingqitu.account.gift");
  if (typeof quota.turns !== "number") return t("lingqitu.account.unknown");
  return "";
}

/** What the panel can honestly say about the balance: still reading, a real answer, or a failed read. */
type QuotaState = "loading" | "ready" | "error";

const PAY_WATCH_MS = 10 * 60 * 1000;
const PAY_WATCH_EVERY_MS = 5000;

/** Asks Shenzhen about one order until it is paid, while the window is in front; stops by itself after ten minutes. */
function usePaymentWatch(onPaid: () => void): (orderId: string) => void {
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  return useCallback((orderId: string) => {
    if (timer.current) clearInterval(timer.current);
    const until = Date.now() + PAY_WATCH_MS;
    timer.current = setInterval(() => {
      const session = readLingqituSession();
      if (Date.now() > until || !session) {
        if (timer.current) clearInterval(timer.current);
        return;
      }
      if (document.hidden) return;
      void fetchLingqituOrder(lingqituPayOrigin(), orderId, session).then((view) => {
        if (!view.ok || view.order.status !== "paid") return;
        if (timer.current) clearInterval(timer.current);
        onPaid();
      }).catch(() => undefined);
    }, PAY_WATCH_EVERY_MS);
  }, [onPaid]);
}

export function LingqituAccountPanel() {
  const [packages, setPackages] = useState<LingqituPackage[]>([]);
  const [paymentsOpen, setPaymentsOpen] = useState(false);
  const [quota, setQuota] = useState<LingqituQuota>({});
  const [quotaState, setQuotaState] = useState<QuotaState>("loading");
  const quotaSession = useRef<string | null>(null);
  const quotaRequest = useRef(0);
  const [note, setNote] = useState("");
  const [paid, setPaid] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [deleteStep, setDeleteStep] = useState<0 | 1>(0);
  const [deleting, setDeleting] = useState(false);
  const token = readLingqituSession();
  const email = readLingqituEmail();
  const load = useCallback(() => {
    void fetch(`${lingqituPayOrigin()}/api/packages`, { headers: { accept: "application/json" } })
      .then((response) => response.json())
      .then((body: { packages?: LingqituPackage[] }) => {
        setPaymentsOpen(paymentsOpenFrom(body));
        setPackages(Array.isArray(body.packages) ? body.packages : []);
      })
      .catch(() => { setPaymentsOpen(false); setPackages([]); });
    const request = ++quotaRequest.current;
    if (!token) {
      quotaSession.current = null;
      setQuota({});
      setQuotaState("ready");
      return;
    }
    // A different account must never see the previous account's balance, not even while the read is in flight.
    if (quotaSession.current !== token) {
      quotaSession.current = token;
      setQuota({});
      setQuotaState("loading");
    }
    const isCurrent = () => quotaRequest.current === request && readLingqituSession() === token;
    void fetchLingqituBoard(lingqituPayOrigin(), token)
      .then((board) => {
        if (!isCurrent()) return;
        if (!board) {
          setQuotaState("error");
          return;
        }
        setQuota(board.quota ?? {});
        setQuotaState("ready");
      })
      .catch(() => { if (isCurrent()) setQuotaState("error"); });
  }, [token]);
  const arrived = useCallback(() => {
    setPaid(true);
    setNote("");
    load();
    window.dispatchEvent(new Event(LINGQITU_QUOTA_CHANGED));
    window.dispatchEvent(new Event(LINGQITU_PAID));
  }, [load]);
  const watchPayment = usePaymentWatch(arrived);
  const refreshOrder = useCallback((orderId: string) => {
    const session = readLingqituSession();
    if (!orderId || !session) return;
    void fetchLingqituOrder(lingqituPayOrigin(), orderId, session).then((view) => {
      if (view.ok && view.order.status === "paid") arrived();
      else setNote(t(view.ok && view.order.status === "pending" ? "lingqitu.pay.pending" : "lingqitu.pay.unconfirmed"));
    });
  }, [arrived]);
  useEffect(() => {
    load();
    window.addEventListener(LINGQITU_QUOTA_CHANGED, load);
    const unsubscribe = window.ogb?.onPaySuccess?.((orderId) => refreshOrder(orderId || readLingqituOrder()));
    return () => {
      window.removeEventListener(LINGQITU_QUOTA_CHANGED, load);
      unsubscribe?.();
    };
  }, [load, refreshOrder]);
  const buy = async (packageId: string) => {
    setPaid(false);
    setNote(t("lingqitu.pay.opening"));
    const origin = lingqituPayOrigin();
    const session = readLingqituSession();
    let result: Awaited<ReturnType<typeof startLingqituCheckout>> | null = null;
    if (session) {
      let accountId = readLingqituUserId();
      if (!accountId) {
        const me = await fetchLingqituMe(origin, session).catch(() => null);
        if (me?.ok) {
          rememberLingqituUserId(me.accountId);
          accountId = me.accountId;
        }
      }
      result = await startLingqituCheckout(origin, packageId, accountId ? { token: session, accountId } : { token: session }).catch(() => null);
    } else {
      result = await startLingqituCheckout(origin, packageId, { clientId: readLingqituClientId() }).catch(() => null);
    }
    if (!result?.ok) {
      setNote(result?.message || t("lingqitu.pay.unavailable"));
      return;
    }
    rememberLingqituOrder(result.orderId);
    setNote(t("lingqitu.pay.pending"));
    if (window.ogb?.openExternal) await window.ogb.openExternal(result.payUrl);
    else window.open(result.payUrl, "_blank", "noopener,noreferrer");
    watchPayment(result.orderId);
  };
  const signOut = async () => {
    setLeaving(true);
    await signOutOfLingqitu();
    window.location.reload();
  };
  const removeAccount = async () => {
    const session = readLingqituSession();
    if (!session || deleting) return;
    setDeleting(true);
    const response = await fetch(`${lingqituPayOrigin()}/api/account/delete`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${session}` },
      body: JSON.stringify({ confirm: true }),
    }).catch(() => null);
    const body = await response?.json().catch(() => null) as { ok?: boolean; message?: string } | null;
    if (!response?.ok || body?.ok !== true) {
      setDeleting(false);
      setNote(body?.message || t("lingqitu.gate.network"));
      return;
    }
    await signOut();
  };
  const visibleQuotaState = !token ? "ready" : quotaSession.current === token ? quotaState : "loading";
  const turns = token && visibleQuotaState === "ready" && typeof quota.turns === "number" ? quota.turns : null;
  const line = visibleQuotaState === "loading"
    ? (token ? t("lingqitu.account.loading") : "")
    : visibleQuotaState === "error"
      ? t("lingqitu.account.loadError")
      : token ? quotaLine(quota) : "";
  return (
    <section data-lingqitu-account className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold text-ink">{t("lingqitu.account.title")}</h2>
          {email && <p className="mt-0.5 truncate text-[13px] text-ink-secondary">{email}</p>}
        </div>
        {token && (
          <button type="button" disabled={leaving} className="ui-button ui-button-md shrink-0 rounded-full" onClick={() => void signOut()}>
            <LogOut size={14} aria-hidden="true" /> {t("lingqitu.account.signOut")}
          </button>
        )}
      </div>
      <div className="rounded-2xl border border-hairline/60 bg-card p-4">
        <p className="text-[13px] text-ink-secondary">{t("lingqitu.account.left")}</p>
        <p className="mt-1 text-[32px] font-semibold leading-none text-ink" data-lingqitu-turns data-lingqitu-quota-state={visibleQuotaState}>
          {visibleQuotaState === "loading" && token ? "…" : turns ?? "–"}
          <span className="ml-1.5 text-[14px] font-normal text-ink-secondary">{t("lingqitu.account.unit")}</span>
        </p>
        {line && <p className="mt-2 text-[13px] text-ink-secondary">{line}</p>}
        {paid && <p role="status" className="mt-3 rounded-xl bg-success/10 px-3 py-2 text-[13px] text-success">{t("lingqitu.pay.paid")}</p>}
        {visibleQuotaState === "ready" && turns === 0 && !paid && <p className="mt-3 rounded-xl bg-accent/10 px-3 py-2 text-[13px] text-ink">{t(paymentsOpen ? "lingqitu.account.empty" : "lingqitu.quota.cardBodyClosed")}</p>}
      </div>
      {packages.length > 0 && (
        <div>
          <h3 className="text-[14px] font-medium text-ink">{t("lingqitu.account.packages")}</h3>
          {!paymentsOpen && <p className="mt-1 text-[13px] text-ink-secondary">{t("lingqitu.pay.closed")}</p>}
          <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {packages.map((item) => {
              const count = packageTurns(item.amount);
              const body = (
                <>
                  <span className="text-[18px] font-semibold text-ink">{Number(item.amount) || item.amount}<span className="ml-0.5 text-[13px] font-normal">{t("lingqitu.account.yuan")}</span></span>
                  {count !== null && <span className="mt-0.5 text-[12px] text-ink-secondary">{t("lingqitu.account.packageTurns", { count: String(count) })}</span>}
                  <span className="mt-2 text-[13px] font-medium text-accent-text">{t(paymentsOpen ? "lingqitu.pay.buy" : "lingqitu.pay.closed")}</span>
                </>
              );
              return (
                <li key={item.id}>
                  {paymentsOpen ? (
                    <button
                      type="button"
                      data-lingqitu-package={item.id}
                      className="flex w-full flex-col items-start rounded-2xl border border-hairline/60 bg-card px-3.5 py-3 text-left transition-colors hover:border-accent-border hover:bg-accent/5"
                      onClick={() => { void buy(item.id); }}
                    >
                      {body}
                    </button>
                  ) : (
                    <div data-lingqitu-package={item.id} className="flex w-full flex-col items-start rounded-2xl border border-hairline/60 bg-card px-3.5 py-3 text-left">
                      {body}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {note && <p role="status" className="text-[13px] text-ink-secondary">{note}</p>}
      <p className="text-[12px] leading-relaxed text-ink-tertiary">{t("lingqitu.account.model")}</p>
      {token && (
        <div className="rounded-2xl border border-hairline/60 p-4">
          {deleteStep === 0 ? (
            <button type="button" className="text-[13px] text-danger underline-offset-2 hover:underline" onClick={() => setDeleteStep(1)}>
              {t("lingqitu.account.delete")}
            </button>
          ) : (
            <div>
              <p className="text-[13px] leading-relaxed text-ink">{t("lingqitu.account.deleteWarn")}</p>
              <button type="button" disabled={deleting} data-lingqitu-delete-confirm className="ui-button ui-button-md mt-3 text-danger" onClick={() => void removeAccount()}>
                {t("lingqitu.account.deleteConfirm")}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

const DESKTOP_ID = /^dsk_[a-f0-9]{16}$/;

type AccountComputer = { id: string; state: "awake" | "asleep" };

export function accountComputerFrom(body: { computer?: { id?: unknown; state?: unknown } } | null): AccountComputer | null {
  const computer = body?.computer;
  if (!computer || typeof computer.id !== "string" || !computer.id) return null;
  return { id: computer.id, state: computer.state === "awake" ? "awake" : "asleep" };
}

export function LingqituComputerStatus({ computer }: { computer: AccountComputer }) {
  return (
    <p className="mt-1 text-[13px] text-ink-secondary" data-lingqitu-computer={computer.id} data-lingqitu-computer-state={computer.state}>
      {t("lingqitu.desktops.one")}
      {computer.state === "awake" ? t("lingqitu.desktops.awake") : t("lingqitu.desktops.asleep")}
      {t("lingqitu.desktops.image")}
    </p>
  );
}

export function LingqituDesktops() {
  const [rows, setRows] = useState<Array<{ id: string; pairedAt: number }>>([]);
  const [computer, setComputer] = useState<AccountComputer | null>(null);
  const [note, setNote] = useState("");
  const here = readAccountDesktopId();
  const load = useCallback(() => {
    const session = readLingqituSession();
    if (!session) { setRows([]); setComputer(null); return; }
    void fetch(`${lingqituPayOrigin()}/api/cloud/computer`, {
      headers: { accept: "application/json", authorization: `Bearer ${session}` },
    })
      .then((response) => response.json())
      .then((body: { computer?: { id?: unknown; state?: unknown }; desktops?: Array<{ id?: unknown; pairedAt?: unknown }> }) => {
        const list = Array.isArray(body?.desktops) ? body.desktops.flatMap((row) => {
          if (!row || typeof row.id !== "string" || !DESKTOP_ID.test(row.id)) return [];
          return [{ id: row.id, pairedAt: typeof row.pairedAt === "number" ? row.pairedAt : 0 }];
        }) : [];
        setRows(list);
        setComputer(accountComputerFrom(body));
      })
      .catch(() => { setRows([]); setComputer(null); });
  }, []);
  useEffect(() => { load(); }, [load]);
  const end = async (id: string) => {
    const session = readLingqituSession();
    if (!session) return;
    const response = await fetch(`${lingqituPayOrigin()}/api/cloud/desktops/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { accept: "application/json", authorization: `Bearer ${session}` },
    }).catch(() => null);
    if (!response?.ok) { setNote(t("lingqitu.gate.network")); return; }
    if (id === readAccountDesktopId()) rememberAccountDesktopId("");
    setNote(t("lingqitu.desktops.ended"));
    load();
  };
  return (
    <section data-lingqitu-desktops className="rounded-2xl border border-hairline/60 bg-card p-4">
      <h2 className="text-[15px] font-medium text-ink">{t("lingqitu.desktops.title")}</h2>
      {computer && <LingqituComputerStatus computer={computer} />}
      {rows.length === 0 && !computer && <p className="mt-1 text-[13px] text-ink-secondary">{t("lingqitu.desktops.empty")}</p>}
      {rows.length > 0 && (
        <ul className="mt-2 space-y-2">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-3 text-[13px]">
              <span className="min-w-0 truncate text-ink">{row.id === here ? t("lingqitu.desktops.this") : row.id}</span>
              <button type="button" className="shrink-0 text-danger" onClick={() => void end(row.id)}>{t("lingqitu.desktops.end")}</button>
            </li>
          ))}
        </ul>
      )}
      {note && <p role="status" className="mt-2 text-[12px] text-ink-secondary">{note}</p>}
    </section>
  );
}

export function LingqituModelNote() {
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<LingqituChatTurn[]>([]);
  const [conversationId, setConversationId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [partial, setPartial] = useState("");
  const active = useRef<AbortController | null>(null);
  const started = useRef(false);
  const account = useRef(readLingqituSession());
  const scrollRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const previousTop = useRef(0);
  const touchY = useRef(0);
  const setFollow = (next: boolean) => {
    followingRef.current = next;
    setFollowing(next);
  };
  useBottomFollowResize(scrollRef, transcriptRef, followingRef, "hosted-chat");
  const jumpToLatest = () => {
    setFollow(true);
    const el = scrollRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight });
      previousTop.current = el.scrollTop;
    }
  };

  useEffect(() => {
    const token = readLingqituSession();
    account.current = token;
    if (!token) return;
    let gone = false;
    void loadLingqituArchive().then((archive) => {
      if (gone || started.current || token !== readLingqituSession() || !archive) return;
      setConversationId(archive.id);
      setTurns(archive.messages);
    });
    const changed = () => {
      if (readLingqituSession() === token) return;
      active.current?.abort();
      active.current = null;
      setBusy(false);
      setPartial("");
      setTurns([]);
      setConversationId("");
      setNote("");
      setDraft("");
      account.current = "";
    };
    window.addEventListener("storage", changed);
    return () => {
      gone = true;
      active.current?.abort();
      active.current = null;
      window.removeEventListener("storage", changed);
    };
  }, []);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    const token = readLingqituSession();
    if (!text || !token || active.current || account.current !== token) return;
    if (hostedChatBlocked()) {
      if (paymentGateAnswered()) setNote(t(chatAccountUnpaid() ? "lingqitu.pay.gate" : "lingqitu.quota.spentClosed"));
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    started.current = true;
    const current = () => active.current === controller && token === readLingqituSession();
    setBusy(true);
    setPartial("");
    setNote("");
    setDraft("");
    const messages: LingqituChatTurn[] = [...turns, { role: "user" as const, content: text }].slice(-20);
    setTurns(messages);
    setFollow(true);
    try {
      const spoken = await completeLingqituChat(messages, conversationId, {
        signal: controller.signal,
        onDelta: (delta) => {
          if (current() && !controller.signal.aborted) setPartial((value) => value + delta);
        },
      });
      if (!current() || controller.signal.aborted) return;
      if (spoken.ok) {
        if (spoken.conversationId) setConversationId(spoken.conversationId);
        setTurns((previous) => [...previous, { role: "assistant", content: spoken.text }]);
      } else setNote(spoken.message || t("lingqitu.gate.network"));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPartial("");
        setBusy(false);
        if (token !== readLingqituSession()) {
          setTurns([]);
          setConversationId("");
          setNote("");
          setDraft("");
        }
      }
    }
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-app text-ink">
      <header className="border-b border-hairline px-6 py-4">
        <h1 className="text-[18px] font-semibold">{t("lingqitu.model.title")}</h1>
        <p className="mt-1 text-[13px] text-ink-secondary">{t("lingqitu.model.body")}</p>
        <p className="mt-1 text-[13px] text-ink-secondary">{t("lingqitu.model.archive")}</p>
      </header>
      <div className="relative min-h-0 flex-1">
      <div ref={scrollRef} tabIndex={0} className="h-full overflow-y-auto overscroll-y-contain px-6 py-4 [overflow-anchor:none]"
        onWheel={(event) => { if (event.deltaY < 0) setFollow(false); }}
        onTouchStart={(event) => { touchY.current = event.touches[0]?.clientY ?? 0; }}
        onTouchMove={(event) => {
          const y = event.touches[0]?.clientY ?? touchY.current;
          if (y > touchY.current) setFollow(false);
          touchY.current = y;
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") setFollow(false);
        }}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget && event.nativeEvent.offsetX >= event.currentTarget.clientWidth) setFollow(false);
        }}
        onScroll={(event) => {
          const el = event.currentTarget;
          const top = el.scrollTop;
          if (!followingRef.current && top > previousTop.current && el.scrollHeight - el.clientHeight - top < BOTTOM_FOLLOW_THRESHOLD) setFollow(true);
          previousTop.current = top;
        }}>
      <div ref={transcriptRef} className="space-y-3">
        {turns.map((turn, index) => (
          <div key={`${turn.role}-${index}`} className={turn.role === "user" ? "whitespace-pre-wrap text-right text-[14px]" : "text-[14px] text-ink-secondary"}>
            {turn.role === "assistant" ? <ChatMarkdown text={turn.content} /> : turn.content}
          </div>
        ))}
        {partial && <div className="text-[14px] text-ink-secondary"><ChatMarkdown text={partial} /></div>}
        {note && <p role="status" className="text-[13px] text-danger">{note}</p>}
      </div>
      </div>
      {!following && <JumpToLatestButton onClick={jumpToLatest} className="bottom-2" />}
      </div>
      <form onSubmit={(event) => void send(event)} className="flex gap-2 border-t border-hairline px-6 py-4">
        <input
          className="min-w-0 flex-1 rounded-full border border-hairline bg-inset px-4 py-2 text-[14px] text-ink"
          value={draft}
          placeholder={t("lingqitu.model.placeholder")}
          onChange={(event) => setDraft(event.target.value)}
        />
        {busy ? (
          <button type="button" onClick={() => active.current?.abort()} className="ui-button ui-button-primary rounded-full px-4 py-2 text-[14px] font-medium">
            {t("chat.stop")}
          </button>
        ) : (
          <button type="submit" disabled={!draft.trim()} className="ui-button ui-button-primary rounded-full px-4 py-2 text-[14px] font-medium disabled:opacity-50">
            {t("lingqitu.model.send")}
          </button>
        )}
      </form>
    </main>
  );
}
