/** Removes one Shenzhen account. Orders stay so a tracking number can still be looked up.
 * The lookup never receives the email, the password, or a conversation.
 * The account computer's disk and login state go with it.
 * Core agent goals, milestones, and tasks go with the account.
 * Audit rows stay, marked to be kept for seven days. */

import { forgetCoreAgent } from "./core-agent.mjs";
import { deleteDomesticComputer } from "./domestic-computer.mjs";
import { forgetOrchestration } from "./orchestration.mjs";

export function deleteShenzhenAccount(tables, userId) {
  const user = tables.usersById.get(userId);
  if (!user) return false;
  if (user.email) tables.users.delete(user.email);
  tables.usersById.delete(userId);
  for (const [key, id] of tables.sessions) if (id === userId) tables.sessions.delete(key);
  for (const [key, row] of tables.desktops) if (row.accountId === userId) tables.desktops.delete(key);
  deleteDomesticComputer(tables, userId);
  for (const [key, row] of tables.approvals) if (row.userId === userId) tables.approvals.delete(key);
  tables.localExecutions?.delete(userId);
  for (const [key, task] of tables.tasks) if (task.userId === userId) tables.tasks.delete(key);
  if (tables.conversations) {
    for (const [key, row] of tables.conversations) if (row.userId === userId) tables.conversations.delete(key);
  }
  forgetOrchestration(tables, userId);
  forgetCoreAgent(tables, userId);
  for (const row of tables.feedback.values()) if (row.userId === userId) delete row.userId;
  for (const key of tables.awakeNotes.keys()) if (String(key).startsWith(`${userId}:`)) tables.awakeNotes.delete(key);
  return true;
}
