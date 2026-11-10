import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  LINGQITU_LOCAL_US_ORIGIN,
  LINGQITU_PACKAGES_URL,
  LINGQITU_PAYMENTS_CLOSED,
  LINGQITU_US_ORIGIN,
  lingqituChatBody,
  lingqituSessionToken,
  openLingqituTask,
  takeLingqituDelta,
  type LingqituChatTurn,
  type LingqituPackage,
} from "../../shared/lingqitu-service";
import { t } from "@/lib/i18n";

const SESSION_KEY = "lingqitu.session";
const TOKEN = /^[a-f0-9]{64}$/i;

export function lingqituPayOrigin(): string {
  return import.meta.env.DEV ? "http://127.0.0.1:8787" : "https://vgyryo.com";
}

export function lingqituUsOrigin(): string {
  return import.meta.env.DEV ? LINGQITU_LOCAL_US_ORIGIN : LINGQITU_US_ORIGIN;
}

export function readLingqituSession(): string {
  try {
    const value = localStorage.getItem(SESSION_KEY) ?? "";
    return TOKEN.test(value) ? value.toLowerCase() : "";
  } catch {
    return "";
  }
}

function remember(token: string): void {
  localStorage.setItem(SESSION_KEY, token.toLowerCase());
}

async function post(path: string, body: Record<string, string>): Promise<{ ok?: boolean; token?: string; message?: string }> {
  const response = await fetch(`${lingqituPayOrigin()}${path}`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return await response.json() as { ok?: boolean; token?: string; message?: string };
}

export function LingqituSessionGate({ children }: { children: ReactNode }) {
  const [token, setToken] = useState(readLingqituSession);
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

const inputClass = "mt-1 w-full rounded-xl border border-hairline bg-inset px-3 py-2 text-[14px] text-ink";

export function LingqituGate({ onSession }: { onSession: (token: string) => void }) {
  const [mode, setMode] = useState<"email" | "phone">("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [registering, setRegistering] = useState(true);
  const [note, setNote] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setNote("");
    const result = mode === "phone"
      ? await post("/api/auth/code", { phone, code }).catch(() => null)
      : await post(registering ? "/api/auth/register" : "/api/auth/login", { email, password }).catch(() => null);
    if (result?.ok && result.token && TOKEN.test(result.token)) {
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
        <div className="mt-4 flex gap-2">
          <button type="button" className="rounded-full bg-raised px-3 py-1 text-[13px]" onClick={() => setMode("email")}>{t("lingqitu.gate.emailMode")}</button>
          <button type="button" className="rounded-full bg-raised px-3 py-1 text-[13px]" onClick={() => setMode("phone")}>{t("lingqitu.gate.phoneMode")}</button>
        </div>
        {mode === "email" ? (
          <>
            <Field label={t("lingqitu.gate.email")}>
              <input className={inputClass} type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} />
            </Field>
            <Field label={t("lingqitu.gate.password")}>
              <input className={inputClass} type="password" autoComplete={registering ? "new-password" : "current-password"} required value={password} onChange={(event) => setPassword(event.target.value)} />
            </Field>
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
          {mode === "phone" ? t("lingqitu.gate.phoneLogin") : registering ? t("lingqitu.gate.register") : t("lingqitu.gate.login")}
        </button>
        {mode === "email" && (
          <button type="button" className="mt-3 w-full text-[13px] text-ink-secondary" onClick={() => setRegistering((value) => !value)}>
            {registering ? t("lingqitu.gate.haveAccount") : t("lingqitu.gate.needAccount")}
          </button>
        )}
        {note && <p role="status" className="mt-3 text-[13px] text-danger">{note}</p>}
      </form>
    </main>
  );
}

export function LingqituAccountPanel() {
  const [packages, setPackages] = useState<LingqituPackage[]>([]);
  const [turns, setTurns] = useState<number | null>(null);
  const token = readLingqituSession();
  useEffect(() => {
    void fetch(LINGQITU_PACKAGES_URL, { headers: { accept: "application/json" } })
      .then((response) => response.json())
      .then((body: { packages?: LingqituPackage[] }) => setPackages(Array.isArray(body.packages) ? body.packages : []))
      .catch(() => setPackages([]));
    if (!token) return;
    void fetch(`${lingqituPayOrigin()}/api/board`, { headers: { accept: "application/json", authorization: `Bearer ${token}` } })
      .then((response) => response.json())
      .then((body: { turns?: unknown }) => { if (typeof body.turns === "number") setTurns(body.turns); })
      .catch(() => setTurns(null));
  }, [token]);
  return (
    <section className="space-y-3">
      <h2 className="text-[16px] font-semibold text-ink">{t("lingqitu.account.title")}</h2>
      <p className="text-[13px] leading-relaxed text-ink-secondary">{t("lingqitu.account.model")}</p>
      <p className="text-[13px] text-ink-secondary">{LINGQITU_PAYMENTS_CLOSED}</p>
      {turns !== null && <p className="text-[13px] text-ink-secondary">{t("lingqitu.account.turns", { count: String(turns) })}</p>}
      <ul className="space-y-2">
        {packages.map((item) => (
          <li key={item.id} className="rounded-xl border border-hairline px-3 py-2 text-[14px] text-ink">
            {item.title} · {item.currency} {item.amount}
          </li>
        ))}
      </ul>
    </section>
  );
}

async function readChat(response: Response, onDelta: (text: string) => void): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const piece = takeLingqituDelta(await response.text());
    if (piece) onDelta(piece);
    return piece;
  }
  const decoder = new TextDecoder();
  let buffer = "";
  let spoken = "";
  for (;;) {
    const step = await reader.read();
    buffer += decoder.decode(step.value ?? new Uint8Array(), { stream: !step.done });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const piece = takeLingqituDelta(part);
      spoken += piece;
      if (piece) onDelta(spoken);
    }
    if (step.done) break;
  }
  if (buffer.trim()) {
    spoken += takeLingqituDelta(buffer);
    onDelta(spoken);
  }
  return spoken.trim();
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
    const messages = [...turns, { role: "user" as const, content: text }].slice(-20);
    setTurns(messages);
    setPending("");
    const opened = await openLingqituTask(lingqituPayOrigin(), token, messages).catch(() => null);
    if (!opened?.ok || !opened.taskId) {
      setNote(opened?.message || t("lingqitu.gate.network"));
      setBusy(false);
      return;
    }
    const session = lingqituSessionToken(token);
    let spoken = "";
    try {
      const response = await fetch(`${lingqituUsOrigin()}/api/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream, application/json",
          authorization: `Bearer ${session}`,
        },
        body: lingqituChatBody(session, messages, opened.taskId),
      });
      if (response.ok) spoken = await readChat(response, setPending);
    } catch {
      spoken = "";
    }
    await fetch(`${lingqituPayOrigin()}/api/cloud/tasks/${encodeURIComponent(opened.taskId)}/settle`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${session}` },
      body: JSON.stringify(spoken ? { text: spoken } : { error: t("lingqitu.gate.network") }),
    }).catch(() => undefined);
    if (spoken) {
      setTurns((current) => [...current, { role: "assistant", content: spoken }]);
      setPending("");
    } else {
      setNote(t("lingqitu.gate.network"));
    }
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
      </form>
    </main>
  );
}
