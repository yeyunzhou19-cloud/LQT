export function resetDesktopEvidence(): void;

export function desktopSessionToken(value: unknown): string;

export function companyPayOrigin(value: unknown): string;

export function companyTaskTurnAllowed(action: unknown): boolean;

export function boundDesktopTask(threadId: string): { taskId: string; action: string; assignmentId?: string; botId?: string } | null;

export function bindDesktopRuntimeTask(threadId: string, task: { taskId?: unknown; action?: unknown; assignmentId?: unknown; botId?: unknown; workspaceRoot?: unknown }): boolean;

export function noteRuntimeEvent(threadId: string, event: object): void;

export function noteRuntimeFiles(threadId: string, files: readonly string[]): void;

export function observedToolFiles(name: string, args: unknown): string[];

export function evidenceFromObservation(observation: unknown): {
  toolCalls: number;
  okToolCalls: number;
  commands: number;
  filesChanged?: string[];
  fileContents?: Array<{ path: string; text: string }>;
} | null;

export function reportRuntimeEvidence(input: {
  token?: unknown;
  payOrigin?: unknown;
  fetchImpl?: typeof fetch;
  taskId?: unknown;
  action?: unknown;
  assignmentId?: unknown;
  botId?: unknown;
  threadId?: unknown;
  ownerUserId?: unknown;
  observationId?: unknown;
  outboxPath?: unknown;
  observation?: unknown;
}): Promise<{ ok: boolean; sent: boolean; status?: number; reason?: string; message?: string }>;

export function flushDesktopTurn(threadId: string, transport: {
  token?: unknown;
  payOrigin?: unknown;
  fetchImpl?: typeof fetch;
  outboxPath?: unknown;
  ownerUserId?: unknown;
}): Promise<{ ok: boolean; sent: boolean; status?: number; reason?: string; message?: string }>;

export function replayDesktopOutbox(outboxPath: string, transport: {
  token?: unknown;
  payOrigin?: unknown;
  fetchImpl?: typeof fetch;
  ownerUserId?: unknown;
}): Promise<{ ok: boolean; replayed: number; remaining: number; reason?: string }>;
