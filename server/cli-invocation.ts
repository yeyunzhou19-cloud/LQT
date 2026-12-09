/** How this CLI was started, so every command it prints can be pasted as is: `npx lingqitu`, `pnpm lingqitu` in a
 * checkout, the Docker image's `docker compose exec lingqitu lingqitu` (LINGQITU_CLI_PREFIX), or plain `lingqitu`. */
export function cliPrefix(env: NodeJS.ProcessEnv = process.env, script = process.argv[1] ?? ""): string {
  const fixed = env.LINGQITU_CLI_PREFIX?.trim();
  if (fixed) return fixed;
  if (env.npm_lifecycle_event === "lingqitu") return "pnpm lingqitu";
  // npm 7+ runs an `npx` package from its cache's `_npx` folder (npm_command=exec alone also marks `npx vitest`).
  if (/[\\/]_npx[\\/]/.test(script)) return "npx lingqitu";
  return "lingqitu";
}

/** `lingqitu <rest>` the way this CLI was started. */
export function cliCommand(rest: string, env?: NodeJS.ProcessEnv, script?: string): string {
  return `${cliPrefix(env, script)} ${rest}`;
}
