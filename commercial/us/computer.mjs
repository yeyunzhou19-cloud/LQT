/** The sidebar opens this on the US host with a Shenzhen screen pass.
 * The JSON answer is the instance address. Pixels are not read here and are not sent to Shenzhen. */

import { readPass } from "../pass.mjs";

export async function handleComputerDesktop(method, authorization, { passKey, openComputer, now = Date.now() }) {
  if (method !== "GET") return { status: 405, body: { error: { message: "方法不对" } } };
  const token = String(authorization ?? "").replace(/^Bearer /, "");
  const pass = readPass(passKey, token, now);
  if (!pass || pass.kind !== "screen") return { status: 401, body: { error: { message: "凭证无效" } } };
  let opened;
  try {
    opened = await openComputer(pass.uid);
  } catch (error) {
    const code = error?.code;
    if (code === "quota") return { status: 402, body: { error: { message: "还没购买额度，云端电脑不会开机。" } } };
    return { status: 503, body: { error: { message: "云端电脑暂时打不开" } } };
  }
  if (!opened?.joinUrl) return { status: 503, body: { error: { message: "云端电脑还在启动" } } };
  const base = opened.joinUrl.replace(/\/$/, "");
  return { status: 200, body: { url: `${base}/#${token}`, accountId: pass.uid } };
}
