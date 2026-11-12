/** Bots of one account share that account's computer. Unbound bots keep their own key. */
const owners = new Map<string, string>();

export function shareAccountComputer(accountId: string, botIds: readonly string[]): void {
  if (!accountId) return;
  owners.set(accountId, accountId);
  for (const botId of botIds) if (botId) owners.set(botId, accountId);
}

export function computerOwnerForBot(botId: string): string {
  return owners.get(botId) ?? botId;
}

export function resetAccountComputers(): void {
  owners.clear();
}
