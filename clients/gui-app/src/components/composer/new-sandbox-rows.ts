import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type {
  SandboxCatalogue,
  SandboxGrowth,
} from "@traycer/protocol/host/sandbox-control";
import type { HostSwitcherNewRow } from "@/components/settings/host-scope/host-switcher-new-rows";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import type { AccountCredits } from "@/hooks/sandboxes/use-account-credits";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxDefaultsLookup } from "@/hooks/sandboxes/use-sandbox-defaults";
import {
  scopeTakesConfiguration,
  type TaskSandboxScope,
} from "@/lib/sandboxes/task-sandbox-scope";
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
  awakePriceDollars,
  fundedRowPrice,
  NEEDS_CREDITS,
  needsCreditsRow,
  newSandboxRowLabel,
  paidByTeamLine,
  paidFromLabel,
  SANDBOXES_CANT_BE_CREATED,
  SANDBOX_SIZES_NOT_LOADED,
  sandboxOsLabel,
  sandboxSizeLabel,
  teamPaysValue,
  usesCreditsClause,
} from "@/lib/sandboxes/sandbox-strings";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chosenCreateAccount,
  stagedCreateAccount,
  stagedCreateNeedsFreshKey,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";

export interface NewRowFacts {
  readonly configuration: StageConfiguration;
  /** Whose credits pay; `null` for a team the app cannot name. */
  readonly credits: StageConfiguration | null;
  /** `null` before the catalogue answers, or when it offers no shape. */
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
  ) => SandboxConfigurationDefaults | null;
}

export function useNewSandboxRowInputs(
  enabled: boolean,
): NewSandboxRowInputs & {
  readonly catalogueState: "loading" | "error" | null;
} {
  const user = useAuthUser().data ?? null;
  const query = useSandboxCatalogue(enabled);
  const defaults = useSandboxDefaultsLookup(enabled);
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

function newRowShape(
  input: NewSandboxRowInputs,
  configuration: StageConfiguration,
): StageShape | null {
  return input.catalogue === null
    ? null
    : configurationStageShape(
        input.catalogue,
        input.defaults(stageConfigurationKey(configuration)),
      );
}

/** What a press on a stage's New row keeps: its shape, and who pays for it. */
interface KeptNewCreate {
  readonly configuration: StageConfiguration;
  readonly shape: StageShape;
  readonly account: AccountContext;
}

/** `null` when the row's next create takes the terms of today. */
export function keptNewCreate(
  stage: StagedSandbox | null,
): KeptNewCreate | null {
  if (stage === null || stage.target.kind !== "new") return null;
  const account = stagedCreateNeedsFreshKey(stage)
    ? chosenCreateAccount(stage.target)
    : stagedCreateAccount(stage);
  if (account === null) return null;
  const { configuration, shape } = stage.target;
  return {
    configuration,
    shape,
    // An answered create says who pays; one that takes a new key is not it.
    account: stagedCreateNeedsFreshKey(stage)
      ? account
      : (stage.createdAccount ?? account),
  };
}

export function newRowFacts(
  input: NewSandboxRowInputs & {
    readonly teamBalanceMc: TeamBalanceMc;
    readonly scope: TaskSandboxScope;
    readonly accountCredits: AccountCredits;
    readonly kept: KeptNewCreate | null;
  },
): readonly NewRowFacts[] {
  const configurations = stageConfigurations(input.user).filter(
    (configuration) => scopeTakesConfiguration(input.scope, configuration),
  );
  return configurations.map((configuration) => {
    const kept =
      input.kept !== null &&
      stageConfigurationKey(input.kept.configuration) ===
        stageConfigurationKey(configuration)
        ? input.kept
        : null;
    const shape = kept?.shape ?? newRowShape(input, configuration);
    const price =
      input.catalogue === null || shape === null
        ? null
        : stagePrice(input.catalogue, shape);
    const credits = input.accountCredits(
      configuration,
      kept === null ? null : kept.account,
    );
    return {
      configuration,
      credits,
      shape,
      grows:
        input.catalogue === null || shape === null
          ? null
          : stageGrowth(input.catalogue, shape),
      uncreatable: input.catalogue !== null && shape === null,
      price,
      needsCredits: stageNeedsCredits(
        stageBalanceMc(input.user, configuration, credits, input.teamBalanceMc),
        price,
      ),
    };
  });
}

/**
 * `New Acme sandbox` over `Linux · 2 vCPU · 4 GB · $0.12 an hour while awake ·
 * uses Acme's credits`; at a short balance `New Acme sandbox · needs
 * credits` over `Linux · 2 vCPU · 4 GB · from $0.12 an hour · uses Acme's
 * credits`. A personal sandbox a team pays for ends in `Paid by Acme`.
 */
export function newRowPresentation(
  facts: NewRowFacts,
  catalogueState: "loading" | "error" | null,
): HostSwitcherNewRow {
  const copy = stageConfigurationCopy(facts.configuration);
  const head = newSandboxRowLabel(copy);
  if (catalogueState === "loading") {
    return {
      configurationKey: stageConfigurationKey(facts.configuration),
      label: head,
      subLine: "Loading sizes and regions…",
      payer: null,
      terms: [],
      configuration: copy,
      disabled: true,
    };
  }
  if (catalogueState === "error") {
    // Its press loads them again and can start the sandbox at once.
    const payer = newRowPayerLine(facts);
    return {
      configurationKey: stageConfigurationKey(facts.configuration),
      label: head,
      subLine: `${SANDBOX_SIZES_NOT_LOADED} ${payer}.`,
      payer,
      terms: [],
      configuration: copy,
      disabled: false,
    };
  }
  if (facts.uncreatable) {
    return {
      configurationKey: stageConfigurationKey(facts.configuration),
      label: head,
      subLine: SANDBOXES_CANT_BE_CREATED,
      payer: null,
      terms: [],
      configuration: copy,
      disabled: true,
    };
  }
  const parts: string[] = [];
  const terms: (readonly [string, string])[] = [];
  if (facts.shape !== null) {
    const os = sandboxOsLabel(facts.shape.os);
    const size = sandboxSizeLabel(
      facts.shape.cpus,
      facts.shape.memoryMb,
      facts.grows,
    );
    parts.push(os, size);
    terms.push(["System", os], ["Size", `${size} RAM`]);
  }
  if (facts.price !== null) {
    parts.push(newRowPrice(facts.price, facts.needsCredits));
    terms.push(["While awake", newRowRate(facts.price, facts.needsCredits)]);
  }
  const payer = newRowPayer(facts);
  parts.push(payer.clause);
  terms.push(payer.term);
  return {
    configurationKey: stageConfigurationKey(facts.configuration),
    label: facts.needsCredits ? `${head} · ${NEEDS_CREDITS}` : head,
    subLine: parts.join(" · "),
    payer: newRowPayerLine(facts),
    terms,
    configuration: copy,
    disabled: false,
  };
}

/** `Paid by Acme`, `Uses your credits`: who pays, said beside the control. */
export function newRowPayerLine(facts: NewRowFacts): string {
  const { clause } = newRowPayer(facts);
  return `${clause.charAt(0).toUpperCase()}${clause.slice(1)}`;
}

function newRowPayer(facts: NewRowFacts): {
  readonly clause: string;
  readonly term: readonly [string, string];
} {
  const { configuration, credits } = facts;
  if (configuration.kind === "personal" && credits?.kind !== "personal") {
    const teamName = credits === null ? null : credits.teamName;
    return {
      clause: paidByTeamLine(teamName),
      term: ["Paid by", teamPaysValue(teamName)],
    };
  }
  const copy = stageConfigurationCopy(configuration);
  return {
    clause: usesCreditsClause(copy),
    term: ["Paid from", paidFromLabel(copy)],
  };
}

/** The sub-line's price as a card value: `$0.12 / hour`, with its `from`. */
function newRowRate(price: StagePrice, needsCredits: boolean): string {
  const rate = `${awakePriceDollars(price.awakeMcPerHour, price.offer)} / hour`;
  const from = needsCredits ? price.offer === null : !price.exact;
  return from ? `from ${rate}` : rate;
}

function newRowPrice(price: StagePrice, needsCredits: boolean): string {
  return needsCredits
    ? needsCreditsRow(price.awakeMcPerHour, price.offer)
    : fundedRowPrice(price.awakeMcPerHour, price.offer, price.exact);
}
