import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { z } from "zod";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import {
  deleteConfigurationItem,
  putConfigurationItem,
} from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentConfigurationItemPutRequest,
  EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  ITEM_READS,
  refreshReadsAfterItemWrite,
} from "@/hooks/environment/revision-rereads";
import {
  awaitFreshReads,
  commitFencedWrite,
  matchesProviderItemWriteReads,
} from "@/hooks/environment/await-fresh-configuration-reads";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import {
  useEnvironmentItemsQuery,
  type ItemsPage,
} from "@/hooks/environment/use-environment-items-query";
import { useOneConfigurationWrite } from "@/hooks/environment/use-one-configuration-write";
import { useCanEditConfigurationNow } from "@/components/settings/environment/configuration-source";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  knownRevision,
  noteItemDeleted,
  noteItemSaved,
} from "@/lib/environment/revision-reads";
import { environmentMutationKeys } from "@/lib/query-keys";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";

/**
 * Providers enabled by default when an environment has no `provider_enabled`
 * row yet (matches T1/T3 `DEFAULT_ENABLED_HARNESS_IDS`). `traycer` defaults
 * off (billed credits opt-in); any other provider stays on when already
 * authenticated so upgrades never switch off an active provider.
 */
export const DEFAULT_ENABLED_HARNESS_IDS: ReadonlySet<string> = new Set([
  "claude",
  "codex",
  "antigravity",
]);

export const providerEnabledValueSchema = z.object({
  enabled: z.boolean(),
});
export type ProviderEnabledValue = z.infer<typeof providerEnabledValueSchema>;

export const providerAutoJudgeValueSchema = z.object({
  autoJudge: z.enum(["traycer", "provider"]),
});
export type ProviderAutoJudgeValue = z.infer<
  typeof providerAutoJudgeValueSchema
>;

/**
 * Mirrors authn's strict `provider_options` value: every key is optional and
 * absent when cleared. The template stores up to 256 characters; the field
 * a person types is capped at the host set-request's 200. A number outside
 * 1..300 is not a timeout.
 */
export const providerOptionsValueSchema = z.object({
  nativeSubagents: z.boolean().optional(),
  nativeMemory: z.boolean().optional(),
  claudeArtifacts: z.boolean().optional(),
  claudeAgentLaunchNativeMemory: z.boolean().optional(),
  claudeAgentLaunchLeanSkills: z.boolean().optional(),
  claudeSessionNameTemplate: z.string().max(256).optional(),
  catalogProbeTimeoutSeconds: z.number().int().min(1).max(300).optional(),
});
export type ProviderOptionsValue = z.infer<typeof providerOptionsValueSchema>;

/** A stored null is the key absent. Sibling keys still parse. */
function withoutNullFields(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const dropped: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (field !== null) dropped[key] = field;
  }
  return dropped;
}

/** The options object authn would store, or null when the value is not one. */
export function providerOptionsFromUnknown(
  value: unknown,
): ProviderOptionsValue | null {
  const parsed = providerOptionsValueSchema.safeParse(withoutNullFields(value));
  return parsed.success ? parsed.data : null;
}

export const modelProviderConfigValueSchema = z.object({
  hidden: z.boolean(),
});
export type ModelProviderConfigValue = z.infer<
  typeof modelProviderConfigValueSchema
>;

export const skillProviderToggleValueSchema = z.object({
  enabled: z.boolean(),
});
export type SkillProviderToggleValue = z.infer<
  typeof skillProviderToggleValueSchema
>;

export type ProviderEnvironmentItemKind =
  | "provider_enabled"
  | "provider_auto_judge"
  | "provider_options"
  | "model_provider_config"
  | "skill_provider_toggle";

export function findProviderEnvironmentItem(
  items: readonly ConfigurationItem[],
  kind: ProviderEnvironmentItemKind,
  key: string,
): ConfigurationItem | null {
  return (
    items.find(
      (item) => item.kind === kind && item.key === key && isAllOs(item.os),
    ) ?? null
  );
}

/**
 * Resolves a provider's cloud enabled state from `provider_enabled` items alone
 * (zero host RPCs). Matches T1/T3 absent-row defaults.
 */
export function resolveCloudProviderEnabled(args: {
  readonly providerId: ProviderId;
  readonly items: readonly ConfigurationItem[];
  readonly hasExistingAuth: boolean;
}): boolean {
  const harnessId = harnessIdOfProvider(args.providerId);
  const row = findProviderEnvironmentItem(
    args.items,
    "provider_enabled",
    harnessId,
  );
  if (row !== null) {
    const parsed = providerEnabledValueSchema.safeParse(row.value);
    if (parsed.success) return parsed.data.enabled;
  }
  if (DEFAULT_ENABLED_HARNESS_IDS.has(harnessId)) return true;
  if (harnessId === "traycer") return false;
  return args.hasExistingAuth;
}

export function readProviderAutoJudge(
  items: readonly ConfigurationItem[],
  providerId: ProviderId,
): {
  readonly value: "traycer" | "provider";
  readonly item: ConfigurationItem | null;
} {
  const harnessId = harnessIdOfProvider(providerId);
  const item = findProviderEnvironmentItem(
    items,
    "provider_auto_judge",
    harnessId,
  );
  if (item !== null) {
    const parsed = providerAutoJudgeValueSchema.safeParse(item.value);
    if (parsed.success) return { value: parsed.data.autoJudge, item };
  }
  return { value: "traycer", item };
}

export function readProviderOptions(
  items: readonly ConfigurationItem[],
  providerId: ProviderId,
): {
  readonly value: ProviderOptionsValue;
  readonly item: ConfigurationItem | null;
} {
  const harnessId = harnessIdOfProvider(providerId);
  const item = findProviderEnvironmentItem(
    items,
    "provider_options",
    harnessId,
  );
  if (item !== null) {
    const parsed = providerOptionsFromUnknown(item.value);
    if (parsed !== null) return { value: parsed, item };
  }
  return { value: {}, item };
}

export function readModelProviderHidden(
  items: readonly ConfigurationItem[],
  providerId: ProviderId,
  modelProviderId: string,
): { readonly hidden: boolean; readonly item: ConfigurationItem | null } {
  const key = `${harnessIdOfProvider(providerId)}:${modelProviderId}`;
  const item = findProviderEnvironmentItem(items, "model_provider_config", key);
  if (item !== null) {
    const parsed = modelProviderConfigValueSchema.safeParse(item.value);
    if (parsed.success) return { hidden: parsed.data.hidden, item };
  }
  return { hidden: false, item };
}

export function readSkillProviderToggle(
  items: readonly ConfigurationItem[],
  providerId: ProviderId,
  skillKeySuffix: string,
): {
  readonly enabled: boolean | null;
  readonly item: ConfigurationItem | null;
} {
  const key = `${harnessIdOfProvider(providerId)}:${skillKeySuffix}`;
  const item = findProviderEnvironmentItem(items, "skill_provider_toggle", key);
  if (item !== null) {
    const parsed = skillProviderToggleValueSchema.safeParse(item.value);
    if (parsed.success) return { enabled: parsed.data.enabled, item };
  }
  return { enabled: null, item };
}

/**
 * A computer's page: its variables, its environment's providers, and the
 * accounts, which decide whether a provider without a row of its own is on. The
 * page and all its tabs draw from the one read, so moving between them waits
 * for nothing.
 */
const COMPUTER_PAGE: ItemsPage = {
  name: "host-overrides-env-items",
  kinds: [
    "managed_profile",
    "env_override",
    "variable",
    "shell",
    "pack_policy",
    "mcp_server",
    "provider_enabled",
    "provider_auto_judge",
    "provider_options",
    "model_provider_config",
    "skill_provider_toggle",
  ],
};

/**
 * Reads an environment's configuration items by explicit `environmentId`
 * (for Host tabs that know their bound environment id directly).
 */
export function useEnvironmentItemsByIdQuery(args: {
  readonly environmentId: string | null;
  readonly enabled: boolean;
}): UseQueryResult<readonly ConfigurationItem[], HostRpcError> {
  return useEnvironmentItemsQuery({
    page: COMPUTER_PAGE,
    environmentId: args.environmentId ?? "",
    enabled: args.enabled && args.environmentId !== null,
    mapItems: (items) => items,
  });
}

export interface ProviderEnvironmentItemPut {
  readonly environmentId: string;
  readonly kind: ProviderEnvironmentItemKind;
  readonly key: string;
  readonly value: EnvironmentConfigurationItemPutRequest["value"];
  readonly revision: number | null;
}

export interface ProviderEnvironmentItemDelete {
  readonly environmentId: string;
  readonly kind: ProviderEnvironmentItemKind;
  readonly key: string;
  readonly revision: number | null;
}

interface ItemPress {
  readonly cloud: EnvironmentCloud | null;
  readonly mayWrite: () => boolean;
}

export const ENVIRONMENT_ITEM_WRITE_FAILED = "Couldn't save these settings.";

function refreshItemReads(
  queries: QueryClient,
  environmentId: string,
  stored: boolean,
): void {
  void refreshReadsAfterItemWrite(queries, environmentId, stored, ITEM_READS);
  void queries.invalidateQueries({
    queryKey: hostOverrideQueryKeys.environment(environmentId),
  });
}

function fenceItemReads(
  queries: QueryClient,
  environmentId: string,
): Promise<boolean> {
  return awaitFreshReads(
    queries,
    (queryKey) => matchesProviderItemWriteReads(queryKey, environmentId),
    () => refreshItemReads(queries, environmentId, true),
  );
}

function rejectUnwritable(captured: ItemPress): EnvironmentCloud {
  if (captured.cloud === null || !captured.mayWrite()) {
    throw new Error(ENVIRONMENT_ITEM_WRITE_FAILED);
  }
  return captured.cloud;
}

/**
 * Writes one of the five cloud provider/skill item kinds through authn,
 * gated by `usePressCapturedMutation` + `useCanEditConfigurationNow()`,
 * and invalidates both configuration items and host-override summaries.
 */
export function usePutProviderEnvironmentItemMutation(): UseMutationResult<
  EnvironmentConfigurationItemWriteResponse,
  Error,
  ProviderEnvironmentItemPut
> {
  const source = useEnvironmentCloud();
  const mayWrite = useCanEditConfigurationNow();
  const queries = useQueryClient();
  const inner = usePressCapturedMutation<
    EnvironmentConfigurationItemWriteResponse,
    Error,
    ProviderEnvironmentItemPut,
    ItemPress
  >((): ItemPress => ({ cloud: source === null ? null : source(), mayWrite }), {
    mutationKey: environmentMutationKeys.configurationItemsPut(),
    mutationFn: async (write, captured) =>
      commitFencedWrite({
        run: async () => {
          const answer = await putConfigurationItem(
            rejectUnwritable(captured),
            {
              environmentId: write.environmentId,
              kind: write.kind,
              key: write.key,
              os: null,
              value: write.value,
              revision: write.revision,
              from: null,
            },
          );
          noteItemSaved(queries, write, answer.movedTo);
          return answer;
        },
        failedText: ENVIRONMENT_ITEM_WRITE_FAILED,
        refresh: () => refreshItemReads(queries, write.environmentId, false),
        fence: () => fenceItemReads(queries, write.environmentId),
      }),
  });
  return useOneConfigurationWrite(inner, ENVIRONMENT_ITEM_WRITE_FAILED);
}

export function useDeleteProviderEnvironmentItemMutation(): UseMutationResult<
  EnvironmentConfigurationItemWriteResponse,
  Error,
  ProviderEnvironmentItemDelete
> {
  const source = useEnvironmentCloud();
  const mayWrite = useCanEditConfigurationNow();
  const queries = useQueryClient();
  const inner = usePressCapturedMutation<
    EnvironmentConfigurationItemWriteResponse,
    Error,
    ProviderEnvironmentItemDelete,
    ItemPress
  >((): ItemPress => ({ cloud: source === null ? null : source(), mayWrite }), {
    mutationKey: environmentMutationKeys.configurationItemsDelete(),
    mutationFn: async (write, captured) =>
      commitFencedWrite({
        run: async () => {
          const knownWhenSent = knownRevision(queries, write.environmentId);
          const answer = await deleteConfigurationItem(
            rejectUnwritable(captured),
            {
              environmentId: write.environmentId,
              kind: write.kind,
              key: write.key,
              os: null,
              revision: write.revision,
            },
          );
          if (answer.outcome === "saved")
            noteItemDeleted(queries, write, knownWhenSent);
          return answer;
        },
        failedText: ENVIRONMENT_ITEM_WRITE_FAILED,
        refresh: () => refreshItemReads(queries, write.environmentId, false),
        fence: () => fenceItemReads(queries, write.environmentId),
      }),
  });
  return useOneConfigurationWrite(inner, ENVIRONMENT_ITEM_WRITE_FAILED);
}
