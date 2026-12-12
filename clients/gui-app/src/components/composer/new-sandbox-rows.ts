import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type {
  SandboxCatalogue,
  SandboxGrowth,
} from "@traycer/protocol/host/sandbox-control";
import type { HostSwitcherNewRow } from "@/components/settings/host-scope/host-switcher-new-rows";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxDefaultsLookup } from "@/hooks/sandboxes/use-sandbox-defaults";
import {
  configurationStageShape,
  defaultStageShape,
  stageBalanceMc,
  stageConfigurationCopy,
  stageConfigurationKey,
  stageConfigurations,
  stageGrowth,
  stageNeedsCredits,
  stagePrice,
  type SandboxConfigurationDefaults,
  type StageConfiguration,
  type StagePrice,
  type StageShape,
  type TeamBalanceMc,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  fundedRowPrice,
  NEEDS_CREDITS,
  needsCreditsRow,
  newSandboxRowLabel,
  SANDBOXES_CANT_BE_CREATED,
  SANDBOX_SIZES_NOT_LOADED,
  sandboxOsLabel,
  sandboxSizeLabel,
  usesCreditsClause,
} from "@/lib/sandboxes/sandbox-strings";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

export interface NewRowFacts {
  readonly configuration: StageConfiguration;
  readonly defaultsPending: boolean;
  /** `null` while reads are pending or when no shape is available. */
  readonly shape: StageShape | null;
  /** What the shape grows to; `null` for a fixed shape. */
  readonly grows: SandboxGrowth | null;
  /** The catalogue answered with nothing this account can create. */
  readonly uncreatable: boolean;
  readonly price: StagePrice | null;
  readonly needsCredits: boolean;
}

interface NewSandboxRowInputs {
  readonly user: AuthenticatedUser | null;
  readonly catalogue: SandboxCatalogue | null;
  readonly defaults: (
    configurationKey: string,
  ) => SandboxConfigurationDefaults | null | undefined;
}

export function useNewSandboxRowInputs(
  enabled: boolean,
  defaultsStarted: boolean | undefined,
): NewSandboxRowInputs & {
  readonly catalogueState: "loading" | "error" | null;
} {
  const user = useAuthUser().data ?? null;
  const query = useSandboxCatalogue(enabled);
  const defaults = useSandboxDefaultsLookup(enabled, defaultsStarted);
  return {
    user,
    catalogue: query.data ?? null,
    defaults,
    catalogueState: catalogueStateOf(query),
  };
}

/** `null` once the catalogue answered; otherwise whether its read failed. */
export function catalogueStateOf(
  query: UseQueryResult<SandboxCatalogue>,
): "loading" | "error" | null {
  if (query.data !== undefined) return null;
  return query.isError ? "error" : "loading";
}

/** Whether the existing New rows can stage a usable shape. */
export function hasStageableNewSandboxRow(
  catalogue: SandboxCatalogue | null,
): boolean {
  // Personal is always offered. Defaults can change its shape, but cannot
  // create a shape without a provider or remove the catalogue fallback.
  return catalogue !== null && defaultStageShape(catalogue) !== null;
}

export function useSandboxCatalogueReader(): () => SandboxCatalogue | null {
  const queryClient = useQueryClient();
  const auth = useHostBinding()?.auth ?? null;
  return () => {
    const { contextMetadata, status } = useAuthStore.getState();
    if (auth === null || status !== "signed-in") return null;
    return (
      queryClient.getQueryData<SandboxCatalogue>(
        sandboxQueryKeys.catalogue(auth, contextMetadata?.userId ?? null, null),
      ) ?? null
    );
  };
}

export function newRowFacts(
  input: NewSandboxRowInputs & {
    readonly teamBalanceMc: TeamBalanceMc;
  },
): readonly NewRowFacts[] {
  return stageConfigurations(input.user).map((configuration) => {
    const defaults = input.defaults(stageConfigurationKey(configuration));
    const defaultsPending = defaults === undefined;
    const shape =
      input.catalogue === null || defaultsPending
        ? null
        : configurationStageShape(input.catalogue, defaults);
    const price =
      input.catalogue === null || shape === null
        ? null
        : stagePrice(input.catalogue, shape);
    return {
      configuration,
      defaultsPending,
      shape,
      grows:
        input.catalogue === null || shape === null
          ? null
          : stageGrowth(input.catalogue, shape),
      uncreatable:
        !defaultsPending && input.catalogue !== null && shape === null,
      price,
      needsCredits: stageNeedsCredits(
        stageBalanceMc(input.user, configuration, input.teamBalanceMc),
        price,
      ),
    };
  });
}

/**
 * `New Acme sandbox` over `Linux · 2 vCPU · 4 GB · $0.12 an hour while awake ·
 * uses Acme's credits`; at a short balance `New Acme sandbox · needs
 * credits` over `Linux · 2 vCPU · 4 GB · from $0.12 an hour · uses Acme's
 * credits`.
 */
export function newRowPresentation(
  facts: NewRowFacts,
  catalogueState: "loading" | "error" | null,
): HostSwitcherNewRow {
  const copy = stageConfigurationCopy(facts.configuration);
  const head = newSandboxRowLabel(copy);
  if (facts.defaultsPending || catalogueState !== null) {
    const loading = facts.defaultsPending || catalogueState === "loading";
    return {
      configurationKey: stageConfigurationKey(facts.configuration),
      label: head,
      subLine: loading
        ? "Loading sizes and regions…"
        : SANDBOX_SIZES_NOT_LOADED,
      configuration: copy,
      disabled: loading,
      ...(facts.defaultsPending ? { defaultsPending: true } : {}),
    };
  }
  if (facts.uncreatable) {
    return {
      configurationKey: stageConfigurationKey(facts.configuration),
      label: head,
      subLine: SANDBOXES_CANT_BE_CREATED,
      configuration: copy,
      disabled: true,
    };
  }
  const parts: string[] = [];
  if (facts.shape !== null) {
    parts.push(
      sandboxOsLabel(facts.shape.os),
      sandboxSizeLabel(facts.shape.cpus, facts.shape.memoryMb, facts.grows),
    );
  }
  if (facts.price !== null) {
    parts.push(newRowPrice(facts.price, facts.needsCredits));
  }
  parts.push(usesCreditsClause(copy));
  return {
    configurationKey: stageConfigurationKey(facts.configuration),
    label: facts.needsCredits ? `${head} · ${NEEDS_CREDITS}` : head,
    subLine: parts.join(" · "),
    configuration: copy,
    disabled: false,
  };
}

function newRowPrice(price: StagePrice, needsCredits: boolean): string {
  return needsCredits
    ? needsCreditsRow(price.awakeMcPerHour, price.offer)
    : fundedRowPrice(price.awakeMcPerHour, price.offer, price.exact);
}
