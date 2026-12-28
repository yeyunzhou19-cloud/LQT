/** Company catalog a paid account may name. Auto-route is the empty choice.
 * `op-5-5` is shown as OP-5.5. The other ids are their own display names. */

export const COMPANY_CATALOG = [
  { id: "op-5-5", label: "OP-5.5" },
  { id: "sn-5-5", label: "sn-5-5" },
  { id: "fb-5-2", label: "fb-5-2" },
  { id: "hk-5-5", label: "hk-5-5" },
];

const AUTO_LABEL = "灵启途";

export function companyCatalogId(value, rows = COMPANY_CATALOG) {
  if (typeof value !== "string") return "";
  const id = value.trim();
  return rows.some((row) => row.id === id) ? id : "";
}

export function companyCatalogLabel(value) {
  const id = companyCatalogId(value);
  const row = COMPANY_CATALOG.find((item) => item.id === id);
  return row ? row.label : "";
}

export function companyCatalogChoice(value, rows = COMPANY_CATALOG) {
  const id = companyCatalogId(value, rows);
  return rows.find(row => row.id === id) ?? null;
}

export function mountCompanyCatalog(select, rows = COMPANY_CATALOG) {
  const version = JSON.stringify(rows);
  if (!select || select.dataset.companyCatalog === version) return;
  const previous = select.value;
  select.replaceChildren();
  const auto = document.createElement("option");
  auto.value = "";
  auto.textContent = AUTO_LABEL;
  select.append(auto);
  for (const row of rows) {
    const option = document.createElement("option");
    option.value = row.id;
    option.textContent = row.label;
    select.append(option);
  }
  if (previous) {
    if (!rows.some(row => row.id === previous)) {
      const removed = document.createElement("option");
      removed.value = previous;
      removed.textContent = previous + "（已停用，请重新选择）";
      select.append(removed);
    }
    select.value = previous;
  }
  select.dataset.companyCatalog = version;
}
