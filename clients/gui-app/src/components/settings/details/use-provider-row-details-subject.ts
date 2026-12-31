import {
  canonicalEnvOverrideKey,
  chooseEnvOverrideRow,
} from "@traycer/protocol/host/environment/env-override-key";
import { usePersonalHostState } from "@/components/settings/personal/personal-page-context";
import type { DetailsSubject } from "@/lib/settings-details-entry";
import { useDetailsEnvironmentId } from "./use-details-environment-id";

export function useProviderRowDetailsSubject(
  kind: string,
  itemKey: string,
): DetailsSubject | null {
  const environmentId = useDetailsEnvironmentId();
  return environmentId === null ? null : { environmentId, kind, key: itemKey };
}

function matchedStatusKey(
  items: readonly {
    readonly kind: string;
    readonly key: string;
    readonly os: "any" | "linux" | "macos" | "windows";
    readonly desiredRevision: number;
  }[],
  kind: "managed_profile" | "env_override",
  itemKey: string,
): string | null {
  if (kind !== "env_override") {
    return (
      items.find((item) => item.kind === kind && item.key === itemKey)?.key ??
      null
    );
  }
  const target = canonicalEnvOverrideKey(itemKey);
  const winner = chooseEnvOverrideRow(
    items
      .filter(
        (item) =>
          item.kind === "env_override" &&
          canonicalEnvOverrideKey(item.key) === target,
      )
      .map((item) => ({
        key: item.key,
        os: item.os,
        revision: item.desiredRevision,
      })),
    "projected",
  );
  return winner?.key ?? null;
}

/** Native-only rows have no configuration history address. */
export function useAppliedProviderItemDetailsSubject(
  kind: "managed_profile" | "env_override",
  itemKey: string,
): DetailsSubject | null {
  const state = usePersonalHostState();
  const matchedKey =
    state?.kind === "ready"
      ? matchedStatusKey(state.status.items, kind, itemKey)
      : null;
  const subject = useProviderRowDetailsSubject(kind, matchedKey ?? itemKey);
  return matchedKey !== null ? subject : null;
}
