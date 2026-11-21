import { useState, type FormEvent } from "react";
import { connectOwnEngine, clearOwnEngine, publicOwnEngine, readOwnEngine } from "@/lib/own-engine";
import { lingqituPayOrigin, readLingqituSession } from "@/lib/lingqitu-chat";

const PROTOCOLS = [
  ["openai", "OpenAI 兼容"],
  ["anthropic", "Anthropic 兼容"],
  ["gemini", "Gemini 兼容"],
  ["openai_responses", "Responses 兼容"],
] as const;

export const OWN_ENGINE_CHANGED = "lingqitu-own-engine";

function allowLoopback(): boolean {
  return lingqituPayOrigin().startsWith("http://127.0.0.1") || lingqituPayOrigin().startsWith("http://localhost");
}

export function OwnEngineConnect() {
  const loopback = allowLoopback();
  const [saved, setSaved] = useState(() => {
    try { return publicOwnEngine(readOwnEngine(localStorage, loopback)); } catch { return null; }
  });
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const publish = () => {
    setSaved(publicOwnEngine(readOwnEngine(localStorage, loopback)));
    window.dispatchEvent(new Event(OWN_ENGINE_CHANGED));
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    const result = await connectOwnEngine({
      fetchImpl: fetch,
      payOrigin: lingqituPayOrigin(),
      token: readLingqituSession(),
      allowLoopback: loopback,
      store: localStorage,
      engine: {
        name: form.get("name"),
        baseUrl: form.get("baseUrl"),
        protocol: form.get("protocol"),
        model: form.get("model"),
        key: form.get("key"),
      },
    });
    const key = event.currentTarget.elements.namedItem("key");
    if (key instanceof HTMLInputElement) key.value = "";
    setFailed(!result.ok);
    setNote(result.ok ? "已保存在这台设备上。" : result.message);
    if (result.ok) publish();
    setBusy(false);
  };

  const remove = () => {
    clearOwnEngine(localStorage);
    setFailed(false);
    setNote("已从这台设备移除。");
    publish();
  };

  return (
    <section data-own-engine className="mx-4 mb-4 rounded-2xl border border-hairline/60 bg-card p-4">
      <h2 className="text-[15px] font-medium text-ink">接入自己的引擎</h2>
      <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">购买之后可以接入一个兼容接口。密钥只留在这台设备上，不会交给账户服务。用自己的接口发起对话，同样扣一次额度。</p>
      {saved && <p className="mt-2 text-[13px] text-ink">当前接口：{saved.name}</p>}
      <form onSubmit={(event) => void save(event)} className="mt-3 grid gap-3">
        <label className="grid gap-1 text-[13px] text-ink">显示名称（可选）
          <input name="name" maxLength={80} autoComplete="off" className="rounded-xl border border-hairline bg-inset px-3 py-2 text-[14px]" />
        </label>
        <label className="grid gap-1 text-[13px] text-ink">接口地址
          <input name="baseUrl" type="url" required placeholder="https://example.com/v1" autoComplete="off" className="rounded-xl border border-hairline bg-inset px-3 py-2 text-[14px]" />
        </label>
        <label className="grid gap-1 text-[13px] text-ink">协议
          <select name="protocol" defaultValue="openai" className="rounded-xl border border-hairline bg-inset px-3 py-2 text-[14px]">
            {PROTOCOLS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-[13px] text-ink">模型标识
          <input name="model" required maxLength={128} autoComplete="off" className="rounded-xl border border-hairline bg-inset px-3 py-2 text-[14px]" />
        </label>
        <label className="grid gap-1 text-[13px] text-ink">密钥
          <input name="key" type="password" required autoComplete="off" className="rounded-xl border border-hairline bg-inset px-3 py-2 text-[14px]" />
        </label>
        <button type="submit" disabled={busy} className="ui-button ui-button-primary rounded-full px-4 py-2 text-[14px] font-medium disabled:opacity-50">保存到这台设备</button>
      </form>
      {saved && <button type="button" onClick={remove} className="mt-3 text-[13px] text-danger">从这台设备移除</button>}
      {note && <p role="status" className={failed ? "mt-2 text-[12px] text-danger" : "mt-2 text-[12px] text-ink-secondary"}>{note}</p>}
    </section>
  );
}
