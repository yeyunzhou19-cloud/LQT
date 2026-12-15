// Credential env names and the strippers that keep them out of child processes. Lives apart from
// config.ts so the lists can grow (one name per engine) without that file growing with them.

/** Workspace credential env names; spawned engine CLIs must never inherit them. */
export const WORKSPACE_CREDENTIAL_ENV = [
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "CEREBRAS_API_KEY",
  "LINGQITU_GROQ_API_KEY",
  "LINGQITU_GREENFERENCE_API_KEY",
  "LINGQITU_META_API_KEY",
  "LINGQITU_DEEPSEEK_API_KEY",
  "LINGQITU_ANTHROPIC_API_KEY",
  "LINGQITU_ANTHROPIC_API_URL",
  "LINGQITU_HOSTED_MODEL_TOKEN",
  "LINGQITU_HOSTED_MODELS",
  "OPENAI_COMPAT_API_KEY",
  "OPENAI_COMPAT_URL",
  "LINGQITU_OPENAI_API_KEY",
  "LINGQITU_OPENROUTER_API_KEY",
  "BOX_TOKEN",
  "OPENCODE_API_KEY",
  "LINGQITU_TTS_KEY",
  "LINGQITU_FISH_AUDIO_API_KEY",
  "LINGQITU_GEMINI_API_KEY",
  "LINGQITU_JEV_API_KEY",
  "LINGQITU_OPENROUTER_DECIDER_KEY",
  "LINGQITU_WORKERS_AI_TOKEN",
  "LINGQITU_OPENAI_IMAGE_KEY",
  "LINGQITU_CUSTOM_IMAGE_KEY",
  "LINGQITU_GEMINI_IMAGE_KEY",
  "LINGQITU_OPENAI_LIVE_KEY", "LINGQITU_TREG_KEY", "LINGQITU_POSTIZ_API_KEY",
  "COMPOSIO_API_KEY",
  "LINGQITU_COMPOSIO_BROKER_TOKEN",
  "LINGQITU_CLOUD_BOAT_TOKEN",
  "LINGQITU_CLOUD_VOICE_TOKEN",
  "LINGQITU_CLOUD_DECIDER_TOKEN",
  "LINGQITU_CLOUD_AI_TOKEN", "LINGQITU_CLOUD_X_TOKEN", "LINGQITU_CLOUD_CONNECTED_APPS_GRANT",
  "LINGQITU_SLACK_WORKER_TOKEN",
  // Not credentials, but they point a shell-capable agent at app-owned state.
  "LINGQITU_BROWSER_CONNECTION", "LINGQITU_USER_DATA", "LINGQITU_BOAT_API",
] as const;

/** Operator secrets only this process reads, plus every `LINGQITU_CLOUD_` var (the underscore leaves out LINGQITU_CLOUDFLARED_PATH). */
export const CONTROL_PLANE_ENV = [
  "LINGQITU_LICENSE_KEY",
  "LINGQITU_INSTALLATION_CREDENTIAL",
  "LINGQITU_ALIYUN_ACCESS_KEY_ID",
  "LINGQITU_ALIYUN_ACCESS_KEY_SECRET",
] as const;
export const CONTROL_PLANE_ENV_PREFIX = "LINGQITU_CLOUD_";

/** Names compare case-insensitively because Windows environments do. */
export function stripControlPlaneEnv(env: Record<string, string | undefined>): void {
  for (const key of Object.keys(env)) {
    const name = key.toUpperCase();
    if (name.startsWith(CONTROL_PLANE_ENV_PREFIX) || (CONTROL_PLANE_ENV as readonly string[]).includes(name)) delete env[key];
  }
}

export function stripWorkspaceCredentialEnv(env: Record<string, string | undefined>): void {
  for (const key of WORKSPACE_CREDENTIAL_ENV) delete env[key];
  stripControlPlaneEnv(env);
}

/** Env a provider CLI may read as its billing identity; a foreign key must never move a subscription CLI onto API billing. */
export const PROVIDER_CREDENTIAL_ENV = [
  "CLINE_API_KEY",
  "ANTHROPIC_API_KEY",
  "FACTORY_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "KIMI_API_KEY",
  "MOONSHOT_API_KEY",
  "MINIMAX_API_KEY",
  "OPENAI_API_KEY",
  "OPENCODE_API_KEY",
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "CEREBRAS_API_KEY",
  "GROQ_API_KEY",
  "GREENFERENCE_API_KEY",
  "META_API_KEY",
  "DEEPSEEK_API_KEY",
  "CURSOR_API_KEY",
  "CURSOR_AUTH_TOKEN",
] as const;

/** Provider keys OpenCode reads from its environment (with ANTHROPIC_API_KEY set it lists Anthropic's models). */
export const OPENCODE_PROVIDER_ENV = [
  "CLINE_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "KIMI_API_KEY",
  "MOONSHOT_API_KEY",
  "MINIMAX_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
] as const;
