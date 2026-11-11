import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  fetchLingqituBoard,
  fetchLingqituMe,
  fetchLingqituOrder,
  lingqituUserId,
  packageTurns,
  reviewLingqituTask,
  startLingqituCheckout,
  type LingqituBoardTask,
  type LingqituChatTurn,
  type LingqituPackage,
  type LingqituQuota,
} from "../../shared/lingqitu-service";
import { t } from "@/lib/i18n";
import { completeLingqituChat, handLingqituSessionToServer, handOffLingqituCloud, lingqituPayOrigin, readLingqituClientId, readLingqituOrder, readLingqituSession, readLingqituUserId, rememberLingqituOrder, rememberLingqituSession, rememberLingqituUserId } from "@/lib/lingqitu-chat";

const TOKEN = /^[a-f0-9]{64}$/i;

function remember(token: string): void {
  rememberLingqituSession(token);
}

async function post(path: string, body: Record<string, string>): Promise<{ ok?: boolean; token?: string; message?: string; user?: { id?: string } }> {
  const response = await fetch(`${lingqituPayOrigin()}${path}`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return await response.json() as { ok?: boolean; token?: string; message?: string; user?: { id?: string } };
}

export function LingqituSessionGate({ children }: { children: ReactNode }) {
  const [token, setToken] = useState(readLingqituSession);
  useEffect(() => handLingqituSessionToServer(), []);
  if (token) return children;
  return <LingqituGate onSession={(next) => { remember(next); setToken(next); }} />;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-3 block text-[13px] text-ink-secondary">
      {label}
      {children}
    </label>
  );
}

const boxClass = "rounded-xl border border-hairline bg-inset px-3 py-2 text-[14px] text-ink";
const inputClass = `mt-1 w-full ${boxClass}`;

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

export function LingqituGate({ onSession }: { onSession: (token: string) => void }) {
  const [mode, setMode] = useState<"email" | "phone">("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [stage, setStage] = useState<EmailStage>("register");
  const [note, setNote] = useState("");
  const [sent, setSent] = useState("");
  const [resendIn, startCountdown] = useCountdown();

  const goTo = (next: EmailStage) => {
    setStage(next);
    setCode("");
    setNote("");
    setSent("");
  };

  const sendCode = async () => {
    setNote("");
    setSent("");
    if (stage === "login") return;
    const result = await post("/api/auth/email-code", { email, purpose: stage }).catch(() => null);
    if (result?.ok) {
      setSent(t("lingqitu.gate.codeSent"));
      startCountdown();
      return;
    }
    setNote(result?.message || t("lingqitu.gate.network"));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setNote("");
    const result = mode === "phone"
      ? await post("/api/auth/code", { phone, code }).catch(() => null)
      : await post(SUBMIT_PATH[stage], stage === "login" ? { email, password } : { email, password, code }).catch(() => null);
    if (result?.ok && result.token && TOKEN.test(result.token)) {
      const accountId = lingqituUserId(result);
      if (accountId) rememberLingqituUserId(accountId);
      onSession(result.token);
      return;
    }
    setNote(result?.message || t("lingqitu.gate.network"));
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-app px-4 text-ink">
      <form onSubmit={(event) => void submit(event)} className="w-full max-w-[420px] rounded-3xl border border-hairline bg-card p-6 shadow-sm">
        <img src="/app-icon-512.png" alt="" width={64} height={64} className="mx-auto size-16 rounded-full" />
        <h1 className="mt-3 text-center text-[28px] font-semibold">{t("lingqitu.gate.title")}</h1>
        <p className="mt-2 text-center text-[14px] leading-relaxed text-ink-secondary">{t("lingqitu.gate.lead")}</p>
        <p className="mt-2 text-center text-[13px] text-ink-secondary">{t("lingqitu.gate.paymentsClosed")}</p>
        {PHONE_ON_SIDECAR && (
          <div className="mt-4 flex gap-2">
            <button type="button" className="rounded-full bg-raised px-3 py-1 text-[13px]" onClick={() => setMode("email")}>{t("lingqitu.gate.emailMode")}</button>
            <button type="button" className="rounded-full bg-raised px-3 py-1 text-[13px]" onClick={() => setMode("phone")}>{t("lingqitu.gate.phoneMode")}</button>
          </div>
        )}
        {mode === "email" ? (
          <>
            <Field label={t("lingqitu.gate.email")}>
              <input className={inputClass} type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} />
            </Field>
            {stage !== "login" && (
              <Field label={t("lingqitu.gate.emailCode")}>
                <span className="mt-1 flex gap-2">
                  <input className={`${boxClass} min-w-0 flex-1`} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required value={code} onChange={(event) => setCode(event.target.value)} />
                  <button type="button" disabled={resendIn > 0 || !email.includes("@")} className="shrink-0 rounded-xl border border-hairline px-3 text-[13px] text-ink disabled:opacity-50" onClick={() => void sendCode()}>
                    {resendIn > 0 ? t("lingqitu.gate.resendIn", { seconds: String(resendIn) }) : t("lingqitu.gate.sendCode")}
                  </button>
                </span>
              </Field>
            )}
            <Field label={stage === "reset" ? t("lingqitu.gate.newPassword") : t("lingqitu.gate.password")}>
              <input className={inputClass} type="password" autoComplete={stage === "login" ? "current-password" : "new-password"} minLength={stage === "login" ? undefined : 8} required value={password} onChange={(event) => setPassword(event.target.value)} />
            </Field>
            {sent && <p role="status" className="mt-2 text-[13px] text-ink-secondary">{sent}</p>}
          </>
        ) : (
          <>
            <Field label={t("lingqitu.gate.phone")}>
              <input className={inputClass} inputMode="numeric" pattern="1\d{10}" required value={phone} onChange={(event) => setPhone(event.target.value)} />
            </Field>
            <Field label={t("lingqitu.gate.code")}>
              <input className={inputClass} inputMode="numeric" pattern="\d{6}" required value={code} onChange={(event) => setCode(event.target.value)} />
            </Field>
          </>
        )}
        <button type="submit" className="mt-4 w-full rounded-full bg-ink px-4 py-2 text-[14px] font-medium text-app">
          {mode === "phone" ? t("lingqitu.gate.phoneLogin") : t(SUBMIT_LABEL[stage])}
        </button>
        {mode === "email" && (
          <div className="mt-3 flex justify-center gap-4 text-[13px] text-ink-secondary">
            {stage === "register" && <button type="button" onClick={() => goTo("login")}>{t("lingqitu.gate.haveAccount")}</button>}
            {stage === "login" && <button type="button" onClick={() => goTo("register")}>{t("lingqitu.gate.needAccount")}</button>}
            {stage === "login" && <button type="button" onClick={() => goTo("reset")}>{t("lingqitu.gate.forgot")}</button>}
            {stage === "reset" && <button type="button" onClick={() => goTo("login")}>{t("lingqitu.gate.backToLogin")}</button>}
          </div>
        )}
        {note && <p role="status" className="mt-3 text-[13px] text-danger">{note}</p>}
      </form>
    </main>
  );
}

function quotaLine(quota: LingqituQuota): string {
  if (quota.total === 0 && typeof quota.turns === "number") return t("lingqitu.account.gift", { count: String(quota.turns) });
  if (typeof quota.total === "number" && quota.total > 0) return t("lingqitu.account.purchased", { total: String(quota.total), count: String(quota.turns ?? 0) });
  if (typeof quota.turns === "number") return t("lingqitu.account.turns", { count: String(quota.turns) });
  return "";
}

export function LingqituAccountPanel() {
  const [packages, setPackages] = useState<LingqituPackage[]>([]);
  const [quota, setQuota] = useState<LingqituQuota>({});
  const [tasks, setTasks] = useState<LingqituBoardTask[]>([]);
  const [note, setNote] = useState("");
  const token = readLingqituSession();
  const load = useCallback(() => {
    void fetch(`${lingqituPayOrigin()}/api/packages`, { headers: { accept: "application/json" } })
      .then((response) => response.json())
      .then((body: { packages?: LingqituPackage[] }) => setPackages(Array.isArray(body.packages) ? body.packages : []))
      .catch(() => setPackages([]));
    if (!token) return;
    void fetchLingqituBoard(lingqituPayOrigin(), token)
      .then((board) => {
        setTasks(board?.tasks ?? []);
        setQuota(board?.quota ?? {});
      })
      .catch(() => { setTasks([]); setQuota({}); });
  }, [token]);
  const refreshOrder = useCallback((orderId: string) => {
    const session = readLingqituSession();
    if (!orderId || !session) return;
    void fetchLingqituOrder(lingqituPayOrigin(), orderId, session).then((view) => {
      const status = view.ok ? view.order.status : "";
      const key = status === "paid" ? "lingqitu.pay.paid" : status === "pending" ? "lingqitu.pay.pending" : "lingqitu.pay.unconfirmed";
      setNote(t(key));
    });
  }, []);
  useEffect(() => {
    load();
    return window.ogb?.onPaySuccess?.((orderId) => {
      refreshOrder(orderId || readLingqituOrder());
      load();
    });
  }, [load, refreshOrder]);
  const buy = async (packageId: string) => {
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
  };
  const line = quotaLine(quota);
  const lanes = [
    ["running", t("lingqitu.board.running")],
    ["review", t("lingqitu.board.review")],
    ["done", t("lingqitu.board.done")],
  ] as const;
  return (
    <section className="space-y-3">
      <h2 className="text-[16px] font-semibold text-ink">{t("lingqitu.account.title")}</h2>
      <p className="text-[13px] leading-relaxed text-ink-secondary">{t("lingqitu.account.model")}</p>
      {line && <p className="text-[13px] text-ink-secondary">{line}</p>}
      <ul className="space-y-2">
        {packages.map((item) => {
          const turns = packageTurns(item.amount);
          return (
            <li key={item.id} className="flex items-center justify-between gap-3 rounded-xl border border-hairline px-3 py-2 text-[14px] text-ink">
              <span>{item.title} · {item.currency} {item.amount}{turns !== null ? ` · ${t("lingqitu.account.packageTurns", { count: String(turns) })}` : ""}</span>
              <button
                type="button"
                className="rounded-full bg-ink px-3 py-1 text-[13px] text-app"
                onClick={() => { void buy(item.id); }}
              >
                {t("lingqitu.pay.buy")}
              </button>
            </li>
          );
        })}
      </ul>
      {note && <p role="status" className="text-[13px] text-ink-secondary">{note}</p>}
      {token && (
        <div className="space-y-2">
          <h3 className="text-[14px] font-medium text-ink">{t("lingqitu.board.title")}</h3>
          {lanes.map(([status, label]) => {
            const rows = tasks.filter((task) => task.status === status);
            return (
              <div key={status}>
                <p className="text-[12px] text-ink-secondary">{label}</p>
                {rows.length === 0 ? <p className="text-[13px] text-ink-secondary">{t("lingqitu.board.empty")}</p> : rows.map((task) => (
                  <div key={task.id} className="mt-1 rounded-xl bg-inset px-3 py-2 text-[14px]">
                    <p>{task.title || task.body}</p>
                    {status === "review" && (
                      <div className="mt-2 flex gap-2">
                        <button type="button" className="text-[13px]" onClick={() => { void reviewLingqituTask(lingqituPayOrigin(), token, task.id, "approve").then(load); }}>{t("lingqitu.board.approve")}</button>
                        <button type="button" className="text-[13px]" onClick={() => { void reviewLingqituTask(lingqituPayOrigin(), token, task.id, "deny").then(load); }}>{t("lingqitu.board.deny")}</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function LingqituModelNote() {
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<LingqituChatTurn[]>([]);
  const [pending, setPending] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    const token = readLingqituSession();
    if (!text || !token || busy) return;
    setBusy(true);
    setNote("");
    setDraft("");
    const messages: LingqituChatTurn[] = [...turns, { role: "user" as const, content: text }].slice(-20);
    setTurns(messages);
    setPending("");
    const spoken = await completeLingqituChat(messages);
    if (spoken.ok) setTurns((current) => [...current, { role: "assistant", content: spoken.text }]);
    else setNote(spoken.message || t("lingqitu.gate.network"));
    setBusy(false);
  };

  const handOff = async () => {
    const text = draft.trim();
    if (!text || !readLingqituSession() || busy) return;
    setBusy(true);
    setNote("");
    setDraft("");
    const messages: LingqituChatTurn[] = [...turns, { role: "user" as const, content: text }].slice(-20);
    setTurns(messages);
    const handed = await handOffLingqituCloud(messages);
    if (handed.ok) setTurns((current) => [...current, { role: "assistant", content: t("lingqitu.model.cloudSent") }]);
    else setNote(handed.message || t("lingqitu.gate.network"));
    setBusy(false);
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-app text-ink">
      <header className="border-b border-hairline px-6 py-4">
        <h1 className="text-[18px] font-semibold">{t("lingqitu.model.title")}</h1>
        <p className="mt-1 text-[13px] text-ink-secondary">{t("lingqitu.model.body")}</p>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-4">
        {turns.map((turn, index) => (
          <p key={`${turn.role}-${index}`} className={turn.role === "user" ? "text-right text-[14px]" : "text-[14px] text-ink-secondary"}>
            {turn.content}
          </p>
        ))}
        {pending && <p className="text-[14px] text-ink-secondary">{pending}</p>}
        {note && <p role="status" className="text-[13px] text-danger">{note}</p>}
      </div>
      <form onSubmit={(event) => void send(event)} className="flex gap-2 border-t border-hairline px-6 py-4">
        <input
          className="min-w-0 flex-1 rounded-full border border-hairline bg-inset px-4 py-2 text-[14px] text-ink"
          value={draft}
          placeholder={t("lingqitu.model.placeholder")}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" disabled={busy || !draft.trim()} className="rounded-full bg-ink px-4 py-2 text-[14px] font-medium text-app disabled:opacity-50">
          {t("lingqitu.model.send")}
        </button>
        <button type="button" disabled={busy || !draft.trim()} className="rounded-full border border-hairline px-4 py-2 text-[14px] disabled:opacity-50" onClick={() => void handOff()}>
          {t("lingqitu.model.cloud")}
        </button>
      </form>
    </main>
  );
}
