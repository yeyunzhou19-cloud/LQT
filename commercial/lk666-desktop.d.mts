export function domesticHarnessCall(
  body: unknown,
  env?: NodeJS.ProcessEnv,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<{ ok: boolean; status: number; body: string; contentType: string }>;

export function domesticComputerAction(
  step: { instruction: string; image: string; width?: number; height?: number; step?: number },
  env?: NodeJS.ProcessEnv,
  fetchImpl?: typeof fetch,
): Promise<unknown>;
