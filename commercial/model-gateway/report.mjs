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
      calls: 0, incomplete: 0, unknownCost: 0, estimatedMicros: {} });
    const group = account.groups.get(key);
    group.calls++;
    if (row.status !== "completed") group.incomplete++;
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(dailyUsage(JSON.parse(readFileSync(0, "utf8")))));
  } catch {
    console.error("Cannot aggregate Pay usage snapshot");
    process.exitCode = 1;
  }
}
