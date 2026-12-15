/** Bots of one signed-in account share that account's computer. With no session, a bot keeps its own key. */
const owners = new Map<string, string>();
let signedInAccount = "";

export function shareAccountComputer(accountId: string, botIds: readonly string[]): void {
  if (!accountId) return;
  signedInAccount = accountId;
  owners.set(accountId, accountId);
  for (const botId of botIds) if (botId) owners.set(botId, accountId);
}

export function computerOwnerForBot(botId: string): string {
  if (botId.startsWith("computer_")) return botId;
  return owners.get(botId) ?? (signedInAccount || botId);
}

export function resetAccountComputers(): void {
  owners.clear();
  signedInAccount = "";
}
