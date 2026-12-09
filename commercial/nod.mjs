/** Spend, an outbound send, and a delete. A lasting row is the category, the outcome, and the time.
 * Conversation text and screen data are not part of the row. Full access is not an input:
 * only `confirm === true` grants, and a refusal stores nothing. */

export const NOD_CATEGORIES = new Set(["spend", "outbound", "delete"]);

export const NOD_NOTICE = "花钱、对外发送和删除都要先点头。完全访问也不会跳过这一步。";

export const NOD_REFUSED = {
  spend: "花钱要先点头。这一步没有执行。",
  outbound: "对外发送要先点头。这一步没有执行。",
  delete: "删除要先点头。这一步没有执行。",
};

const REFUSED_CATEGORY = "网络错误，稍后重试";

export function decideNod(category, confirm) {
  if (!NOD_CATEGORIES.has(category)) return { granted: false, performed: false, message: REFUSED_CATEGORY };
  if (confirm !== true) return { granted: false, performed: false, category, message: NOD_REFUSED[category] };
  return { granted: true, performed: true, category, outcome: "granted" };
}

/** The only fields a granted row may hold. Callers pass these values; the request body is not copied. */
export function grantedApproval(userId, at, category) {
  return { userId, at, category, outcome: "granted" };
}

export function approvalView(row) {
  if (!row || (row.outcome && row.outcome !== "granted")) return null;
  if (!NOD_CATEGORIES.has(row.category)) return null;
  return { at: row.at, category: row.category, outcome: "granted" };
}
