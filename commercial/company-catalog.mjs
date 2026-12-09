/** Company catalog a paid account may name. Auto-route omits the model.
 * `op-5-5` is shown as OP-5.5. The other ids are their own display names. */

export const COMPANY_CATALOG = [
  { id: "op-5-5", label: "OP-5.5" },
  { id: "sn-5-5", label: "sn-5-5" },
  { id: "fb-5-2", label: "fb-5-2" },
  { id: "hk-5-5", label: "hk-5-5" },
];

export function companyCatalogId(value) {
  if (typeof value !== "string") return "";
  const id = value.trim();
  return COMPANY_CATALOG.some((row) => row.id === id) ? id : "";
}

export function companyCatalogLabel(value) {
  const id = companyCatalogId(value);
  const row = COMPANY_CATALOG.find((item) => item.id === id);
  return row ? row.label : "";
}
