import { freeFallback, rankAis } from "../shared/ai-ranking.ts";
import { LINGQITU_HOSTED_INSTANCE_ID } from "../shared/lingqitu-service.ts";
import type { EffortLevel, EngineAccess, InstanceConfigMap, ModelCatalog, ModelSelection, ProviderSnapshot } from "./contracts.ts";

export interface SelectableInstance {
  instanceId: string;
  driverKind: string;
  snapshot: ProviderSnapshot;
  models: ModelCatalog;
  capabilities?: { effortLevels?: readonly EffortLevel[]; modelVariants?: boolean };
  access?: EngineAccess;
  enabled?: boolean;
}

export interface DefaultSelectionContext {
  company?: (instanceId: string) => boolean;
  refusal?: (instance: SelectableInstance) => string | undefined;
  /** What this AI's test message showed: true it answered, false it didn't, undefined not tested (server/tested-ai.ts). */
  answered?: (instance: SelectableInstance) => boolean | undefined;
  /** Commercial session: a ready company driver is the default, ahead of a personal engine. */
  companyDriverFirst?: () => boolean;
}

/** The shared ranking (shared/ai-ranking.ts), with an AI that answered its test ahead of one that didn't or wasn't tested.
 * OpenCode's free backup comes in only once every other AI didn't answer. */
const best = (instances: readonly SelectableInstance[], context: DefaultSelectionContext) => {
  const ranked = rankAis(instances);
  const usable = (list: readonly SelectableInstance[]) => list.find((instance) => context.answered?.(instance) === true)
    ?? list.find((instance) => context.answered?.(instance) !== false);
  return usable(ranked.filter((instance) => !freeFallback(instance))) ?? usable(ranked) ?? ranked[0];
};

/** The saved config's enabled switch and picker group win over what the driver reports. */
/** Every list a person or the server chooses a model from passes here, so a hidden provider drops out of all of them. */
export function withInstanceConfig<T extends SelectableInstance>(instances: readonly T[], configs: InstanceConfigMap): T[] {
  return instances.filter((instance) => configs[instance.instanceId]?.hidden !== true).map((instance) => ({
    ...instance,
    enabled: configs[instance.instanceId]?.enabled ?? instance.enabled,
    ...(configs[instance.instanceId]?.access ? { access: configs[instance.instanceId].access } : {}),
  }));
}

/** A custom endpoint brings its own credential, so its sign-in state does not count. */
export function signedOut(instance: SelectableInstance): boolean {
  return instance.snapshot.state === "available" && instance.access !== "custom" && instance.snapshot.authenticated === false;
}

export function readyToRun(instance: SelectableInstance, context: DefaultSelectionContext = {}): boolean {
  return instance.enabled !== false && instance.snapshot.state === "available" && context.refusal?.(instance) === undefined && !signedOut(instance);
}

const defaultModel = (instance: SelectableInstance) => instance.models.default.trim()
  ? instance.models.default
  : (instance.models.options ?? []).find((model) => model.id.trim())?.id ?? "";

/** 灵启途's own US-hosted model, used when no local engine can run. */
export function hostedLingqituSelection(): ModelSelection {
  return { instanceId: LINGQITU_HOSTED_INSTANCE_ID, model: LINGQITU_HOSTED_INSTANCE_ID };
}

/** A default bot still waiting for an engine takes 灵启途's US model. A chosen engine, or a bot that already has one, stays. */
export function selectionForEmptyDefaultBot(
  bot: { defaultBot?: unknown; modelSelection: ModelSelection },
  boot: ModelSelection,
): ModelSelection | null {
  if (boot.instanceId || boot.model || !bot.defaultBot) return null;
  if (bot.modelSelection.instanceId || bot.modelSelection.model) return null;
  return hostedLingqituSelection();
}

/** True when there was no boot selection, after giving each empty default bot the hosted one. */
export function fillEmptyDefaultBots<Bot extends { id: string; defaultBot?: unknown; modelSelection: ModelSelection }>(
  bots: readonly Bot[],
  boot: ModelSelection,
  apply: (id: string, selection: ModelSelection) => unknown,
): boolean {
  if (boot.instanceId && boot.model) return false;
  for (const bot of bots) {
    const next = selectionForEmptyDefaultBot(bot, boot);
    if (next) apply(bot.id, next);
  }
  return true;
}

/** A saved choice is intentional: an unavailable provider sends new bots to setup, never silently to another provider. On
 * an enrolled desktop a working personal engine beats a Company one, so billing stays the person's choice.
 * A commercial session sets `companyDriverFirst`: the company driver is the default, and a saved personal engine is not. */
export function selectDefaultModelSelection(
  instances: readonly SelectableInstance[],
  preferred?: ModelSelection,
  context: DefaultSelectionContext = {},
): ModelSelection {
  if (context.companyDriverFirst?.()) {
    const companyDriver = instances.find((instance) => instance.driverKind === "lingqitu" && readyToRun(instance, context) && defaultModel(instance));
    if (companyDriver && preferred?.instanceId !== companyDriver.instanceId) {
      return { instanceId: companyDriver.instanceId, model: defaultModel(companyDriver) };
    }
  }
  if (preferred && (preferred.instanceId || preferred.model)) {
    const instance = instances.find((candidate) => candidate.instanceId === preferred.instanceId);
    if (
      instance?.snapshot.state !== "available" ||
      instance.enabled === false ||
      signedOut(instance) ||
      !preferred.model.trim() ||
      // A disallowed saved engine is unusable like an unavailable one: setup, never another provider.
      context.refusal?.(instance) !== undefined ||
      (preferred.variant !== undefined && !instance.capabilities?.modelVariants) ||
      !(instance.models.default === preferred.model || (instance.models.options ?? []).some((model) => model.id === preferred.model))
    ) {
      return { instanceId: "", model: "" };
    }
    const selection = { ...preferred };
    // A saved effort can outlive driver support: keep the model, let the provider use its default effort.
    if (selection.effort && !instance.capabilities?.effortLevels?.includes(selection.effort)) delete selection.effort;
    return selection;
  }
  const available = instances.filter((instance) => instance.enabled !== false && instance.snapshot.state === "available" && context.refusal?.(instance) === undefined && defaultModel(instance));
  const ready = available.filter((instance) => readyToRun(instance, context));
  const company = context.company;
  const personal = company && instances.some((instance) => company(instance.instanceId))
    ? best(ready.filter((instance) => !company(instance.instanceId)), context)
    : undefined;
  const pick = personal ?? best(ready, context) ?? best(available, context);
  return { instanceId: pick?.instanceId ?? "", model: pick ? defaultModel(pick) : "" };
}

/** An explicit effort or variant wins; an engine without the level sends none rather than failing turn 1. */
export function withNewBotEffort(
  selection: ModelSelection,
  effort: EffortLevel | undefined,
  offered: readonly EffortLevel[] | undefined,
): ModelSelection {
  if (!effort || selection.effort !== undefined || selection.variant !== undefined || !offered?.includes(effort)) {
    return selection;
  }
  return { ...selection, effort };
}
