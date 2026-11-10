// A shell exporting LINGQITU_* / LINGQITU_* leaks them into every child and import-time env snapshot.

const AMBIENT_PREFIXES = ["LINGQITU_", "LINGQITU_"] as const;

export function isAmbientLingqituKey(key: string): boolean {
  return AMBIENT_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function stripLingqituEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!isAmbientLingqituKey(key)) clean[key] = value;
  }
  return clean;
}

export function childEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...stripLingqituEnv(process.env), ...overrides };
}
