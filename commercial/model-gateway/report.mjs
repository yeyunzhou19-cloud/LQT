import { supplierReference } from "./usage.mjs";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

// Quota belongs to the billing task. Several supplier calls can share that task.
export function dailyUsage(snapshot) {
  const tasks = new Map(snapshot.tasks);
  const days = new Map();
  const counted = new Set();
  for (const [, row] of snapshot.modelUsage) {
    const day = new Date(row.startedAt).toISOString().slice(0, 10);
    const id = JSON.stringify([day, row.userId]);
    if (!days.has(id)) days.set(id, { day, userId: row.userId, chargedUnits: 0, unsettledTasks: 0, groups: new Map() });
    const account = days.get(id);
    if (row.billingTaskId && !counted.has(row.billingTaskId)) {
      const task = tasks.get(row.billingTaskId);
      if (task?.userId === row.userId) {
        counted.add(row.billingTaskId);
        if (task.hold > 0) account.unsettledTasks++;
        else account.chargedUnits += task.charged;
      } else account.unsettledTasks++;
    }
    const { provider, model, botId, taskId, kind } = row;
    const key = JSON.stringify([provider, model, botId, taskId, kind]);
    if (!account.groups.has(key)) account.groups.set(key, { provider, model, botId, taskId, kind,
      calls: 0, incomplete: 0, unknownCost: 0, estimatedMicros: {}, unverifiedCalls: 0, statementMicros: {} });
    const group = account.groups.get(key);
    group.calls++;
    if (row.status !== "completed") group.incomplete++;
    if (!row.statementCost) group.unverifiedCalls++;
    else {
      const { currency, micros } = row.statementCost;
      const sum = (group.statementMicros[currency] ?? 0) + micros;
      if (!Number.isSafeInteger(sum)) throw new Error("Invalid statement total");
      group.statementMicros[currency] = sum;
    }
    if (!row.estimate) group.unknownCost++;
    else {
      const { currency, micros } = row.estimate;
      const sum = (group.estimatedMicros[currency] ?? 0) + micros;
      if (!Number.isSafeInteger(sum)) throw new Error("Invalid cost total");
      group.estimatedMicros[currency] = sum;
    }
  }
  return Array.from(days.values(), row => ({ ...row, groups: [...row.groups.values()] }));
}

// Only a unique, provider-scoped reference and matching model can attribute a statement line.
export function compareSupplierCosts(snapshot, lines) {
  if (!Array.isArray(lines) || !Array.isArray(snapshot.modelUsage)) throw new Error("Invalid statement");
  const bills = new Map();
  for (const line of lines) {
    const ref = supplierReference(line.provider, line.requestId);
    if (!ref || typeof line.model !== "string" || !line.model || typeof line.currency !== "string" ||
        !/^[A-Z]{3}$/.test(line.currency) || !Number.isSafeInteger(line.micros) || line.micros < 0) throw new Error("Invalid supplier row");
    bills.set(ref, bills.has(ref) ? null : line);
  }
  const counts = new Map();
  for (const [, row] of snapshot.modelUsage) {
    if (row.supplierRef) counts.set(row.supplierRef, (counts.get(row.supplierRef) ?? 0) + 1);
  }
  const summary = { lines: lines.length, matched: 0, missingRef: 0, duplicateRef: 0, modelMismatch: 0,
    missingLine: 0, billedWithoutCompletion: 0, priceDifferences: 0 };
  const modelUsage = snapshot.modelUsage.map(([id, row]) => {
    const ref = row.supplierRef;
    const bill = bills.get(ref);
    const copy = { ...row, statementCost: null };
    if (!ref) summary.missingRef++;
    else if (counts.get(ref) !== 1 || bill === null) summary.duplicateRef++;
    else if (!bill) summary.missingLine++;
    else if (bill.provider !== row.provider || bill.model !== (row.reportedModel ?? row.model)) summary.modelMismatch++;
    else {
      summary.matched++;
      copy.statementCost = { micros: bill.micros, currency: bill.currency };
      if (row.status !== "completed") summary.billedWithoutCompletion++;
      if (row.estimate && (bill.currency !== row.estimate.currency || bill.micros !== row.estimate.micros)) summary.priceDifferences++;
    }
    return [id, copy];
  });
  summary.unmatchedLines = lines.length - summary.matched;
  return { summary, days: dailyUsage({ ...snapshot, modelUsage }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8"));
    const result = process.argv[2] === "--statement" ? compareSupplierCosts(input.snapshot, input.statement) : dailyUsage(input);
    console.log(JSON.stringify(result));
    if (result.summary && Object.entries(result.summary).some(([key, n]) => !["matched", "lines"].includes(key) && n > 0)) process.exitCode = 1;
  } catch {
    console.error("Cannot aggregate Pay usage snapshot");
    process.exitCode = 2;
  }
}
