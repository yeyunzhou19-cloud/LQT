export function computerConfigured(env?: NodeJS.ProcessEnv): boolean;
export function instanceNameFor(accountId: string): string;
export function openComputer(accountId: string, opts?: {
  allowed?: boolean;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => Date;
  pollDelays?: number[];
}): Promise<{ id: string; name: string; state: string; joinUrl: string | null }>;
export function findComputer(accountId: string, opts?: {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => Date;
}): Promise<{ id: string; name: string; state: string; joinUrl: string | null } | null>;
export function deleteComputer(accountId: string, opts?: {
  allowed?: boolean;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => Date;
}): Promise<{ ok: true; remote: boolean }>;
export function sleepComputer(accountId: string, opts?: {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => Date;
}): Promise<{ ok: true }>;
export function execOnComputer(accountId: string, command: string, opts?: {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => Date;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ exitCode: number; stdout: string; stderr: string }>;
export function commandOnInstance(instanceId: string, command: string, opts?: {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => Date;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut?: boolean }>;
