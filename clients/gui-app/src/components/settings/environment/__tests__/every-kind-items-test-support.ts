/**
 * A service holding a row of every item kind, and a cloud that records each
 * items read, for the suites that say which kinds a settings page asks for.
 */
import { z } from "zod";
import { ITEM_ROUTE_KINDS } from "@traycer-clients/shared/environment/authn-environment-schemas";
import type { ConfigurationItemRouteKind } from "@traycer-clients/shared/environment/configuration-settings";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import { createDefaultFallbackPolicy } from "@traycer/protocol/host/fallback-policy";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import { configurationItem } from "./team-configuration-test-support";

export const PROVIDERS_PAGE_KINDS: readonly ConfigurationItemRouteKind[] = [
  "managed_profile",
  "env_override",
  "pack_policy",
  "mcp_server",
  "provider_enabled",
  "provider_auto_judge",
  "provider_options",
  "model_provider_config",
  "skill_provider_toggle",
];

export const COMPUTER_PAGE_KINDS: readonly ConfigurationItemRouteKind[] = [
  ...PROVIDERS_PAGE_KINDS,
  "variable",
  "shell",
];

export function managedAccount(
  harnessId: string,
): EnvironmentConfigurationItem {
  return configurationItem({
    kind: "managed_profile",
    key: `${harnessId}-account`,
    value: {
      name: "Work",
      color: null,
      harnessId,
      accountIdentity: null,
      needsLink: false,
      enabled: true,
    },
  });
}

function rowOf(kind: ConfigurationItemRouteKind): EnvironmentConfigurationItem {
  switch (kind) {
    case "managed_profile":
      return managedAccount("claude");
    case "env_override":
      return configurationItem({
        kind,
        key: "claude:ANTHROPIC_BASE_URL",
        os: "any",
        value: { value: "https://override.example.test" },
      });
    case "variable":
      return configurationItem({
        kind,
        key: "ENV_PORT",
        os: "any",
        value: { value: "8080" },
      });
    case "shell":
      return configurationItem({
        kind,
        key: "shell",
        os: "macos",
        value: { path: "/bin/zsh", args: [] },
      });
    case "auto_policy":
      return configurationItem({
        kind,
        key: "policy",
        value: { body: "Ask before deleting." },
      });
    case "browser_agent_access":
      return configurationItem({
        kind,
        key: "browser",
        value: { enabled: false },
      });
    case "fallback_policy":
      return configurationItem({
        kind,
        key: "fallback",
        value: { document: createDefaultFallbackPolicy() },
      });
    case "storage_policy":
      return configurationItem({
        kind,
        key: "storage",
        value: { chats: true, idleTaskDays: 14, archivedChatHours: 12 },
      });
    case "snapshot_policy":
      return configurationItem({
        kind,
        key: "snapshots",
        value: { quietChatDays: 30 },
      });
    case "provider_enabled":
      return configurationItem({
        kind,
        key: "codex",
        value: { enabled: true },
      });
    default:
      return configurationItem({ kind, key: "claude", value: {} });
  }
}

/** One row of every kind the items route serves. */
export function rowsOfEveryKind(): EnvironmentConfigurationItem[] {
  return ITEM_ROUTE_KINDS.map(rowOf);
}

const itemsAnswer = z.object({ items: z.array(z.unknown()) });

export interface ItemReadsCloud {
  readonly cloud: EnvironmentCloud;
  /** The items reads sent so far. */
  readonly reads: () => readonly EnvironmentTransportRequest[];
}

/** The kind each of `reads` asked for, sorted. */
export function askedKinds(
  reads: readonly EnvironmentTransportRequest[],
): string[] {
  return reads
    .map((read) => new URL(read.url).searchParams.get("kind") ?? "")
    .sort();
}

function isItemsRead(request: EnvironmentTransportRequest): boolean {
  return (
    request.method === "GET" && new URL(request.url).pathname.endsWith("/items")
  );
}

/**
 * `cloud`, recording its items reads. With `widened`, the page is also handed
 * every row of `widened` of any kind it did not ask for, as a read of every
 * kind would hand it.
 */
export function itemReadsCloud(
  cloud: EnvironmentCloud,
  widened: readonly EnvironmentConfigurationItem[] | null,
): ItemReadsCloud {
  const reads: EnvironmentTransportRequest[] = [];
  let widenedOnce = false;
  return {
    reads: () => reads,
    cloud: {
      ...cloud,
      transport: async (request) => {
        if (!isItemsRead(request)) return cloud.transport(request);
        reads.push(request);
        await Promise.resolve();
        const answer = await cloud.transport(request);
        if (widened === null || widenedOnce) return answer;
        widenedOnce = true;
        const asked: ReadonlySet<string> = new Set(askedKinds(reads));
        const held = itemsAnswer.parse(JSON.parse(answer.text ?? "")).items;
        const others = widened.filter((row) => !asked.has(row.kind));
        return {
          status: answer.status,
          text: JSON.stringify({ items: [...held, ...others] }),
        };
      },
    },
  };
}
