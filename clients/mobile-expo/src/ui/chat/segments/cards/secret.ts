import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import {
  createSecretValue,
  listSecretHoldings,
  readSecretsCapabilities,
  type SecretHolding,
  type SecretsCapabilitiesAnswer,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import { replaceSecretValue } from "@traycer-clients/shared/environment/configuration-secrets";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  secretCardView,
  type SecretCardSave,
  type SecretCardView,
} from "@/components/chat/segments/request-secret-policy";
import type {
  SecretEnvironment,
  SecretPlace,
  SecretSaveRight,
} from "@/hooks/environment/team/use-requested-secret";
import { failedWriteLine } from "@/lib/environment/environment-cloud-calls";
import { replaceOutcome } from "@/lib/sandboxes/secret-replace-outcome";
import {
  SECRET_REPLACE_UNCONFIRMED,
  secretCreateUnconfirmedMessage,
  secretNameTakenMessage,
} from "@/lib/sandboxes/secrets-page-copy";
import {
  noSavedSecretsView,
  type SavedSecrets,
} from "@/stores/chats/saved-secrets";
import { call } from "../../../../live/directory/rpc";
import type { AccountReads } from "../../../settings/accountReads";
import { Cells, useCell } from "../../../settings/machine/cell";
import { fleetOf } from "../../../settings/machine/fleet";
import { useTranscript } from "../context";
import { useComputerPlace } from "./place";

const SAVE_FAILED = "Couldn't save this secret.";
const REPLACE_FAILED = "Couldn't replace the value.";

type EnvironmentSave = Exclude<SecretCardSave, { kind: "this_machine" }>;

interface Capabilities {
  readonly answer: SecretsCapabilitiesAnswer | null;
  /** The server's last explicit word refused this person. */
  readonly refused: boolean;
}

interface SecretReads {
  readonly holdings: Cells<readonly SecretHolding[]>;
  readonly capabilities: Cells<Capabilities>;
}

const readsByCloud = new WeakMap<EnvironmentCloud, SecretReads>();

/** What each environment holds and allows, read once for every open card. */
function secretReads(cloud: EnvironmentCloud): SecretReads {
  const held = readsByCloud.get(cloud);
  if (held !== undefined) return held;
  const refusals = new Map<string, boolean>();
  const reads: SecretReads = {
    holdings: new Cells((id: string) => listSecretHoldings(cloud, id), 60_000),
    capabilities: new Cells(async (id: string) => {
      const answer = await readSecretsCapabilities(cloud, id);
      if (answer?.environmentSecretsWrite === true) refusals.set(id, false);
      else if (answer?.environmentSecretsEnabled === true)
        refusals.set(id, true);
      return { answer, refused: refusals.get(id) ?? false };
    }, null),
  };
  readsByCloud.set(cloud, reads);
  return reads;
}

function rightOf(
  capabilities: Capabilities | null,
  failed: boolean,
): SecretSaveRight {
  if (capabilities === null) return failed ? "unknown" : "checking";
  if (capabilities.answer?.environmentSecretsWrite === true) return "may";
  return capabilities.refused ? "refused" : "off";
}

/** Where a secret asked for on the chat's computer is saved. */
function usePlace(
  enabled: boolean,
  programsGetSecrets: boolean,
): { readonly place: SecretPlace; readonly retry: () => void } {
  const { accountReads } = useTranscript().computer;
  const computer = useComputerPlace(enabled ? "live" : null);
  const { asked, own, environments, hosts, host } = computer;
  const row = computer.environment;
  const sandbox = host?.kind === "sandbox";
  const environment = useMemo<SecretEnvironment | null>(
    () =>
      row === null
        ? null
        : {
            environmentId: row.environmentId,
            label: row.kind === "personal" ? "Personal" : row.label,
            personal: row.kind === "personal",
          },
    [row],
  );
  const reads = useMemo(
    () => (accountReads === undefined ? null : secretReads(accountReads.cloud)),
    [accountReads],
  );
  const id =
    environment !== null && (sandbox || programsGetSecrets)
      ? environment.environmentId
      : null;
  const holdings = useCell(
    reads === null || id === null ? null : reads.holdings.of(id),
  );
  const capabilities = useCell(
    reads === null || id === null ? null : reads.capabilities.of(id),
  );
  const retry = () => {
    computer.retry();
    void holdings.refresh();
    void capabilities.refresh();
  };
  const place = ((): SecretPlace => {
    if (enabled && !asked) return { kind: "this_machine" };
    if (own?.status.principal === null) return { kind: "this_machine" };
    if (
      environment === null ||
      hosts === null ||
      own === null ||
      environments === null
    ) {
      const named = own !== null && environments !== null;
      return { kind: computer.failed || named ? "unknown" : "checking" };
    }
    if (id === null) return { kind: "computer_without_secrets", environment };
    return {
      kind: "environment",
      host: sandbox ? "sandbox" : "computer",
      environment,
      right:
        environment.personal && host?.owner?.kind === "team"
          ? "elsewhere"
          : rightOf(capabilities.data, capabilities.failed),
      reachesComputers:
        capabilities.data?.answer?.environmentSecretsReachComputers === true,
      holdings: holdings.data,
      holdingsFailed: holdings.failed,
    };
  })();
  return { place, retry };
}

/** The line to show, or `null` once the environment holds the value. */
async function write(
  { cloud }: AccountReads,
  to: EnvironmentSave,
  name: string,
  value: string,
): Promise<string | null> {
  const { environmentId } = to.environment;
  try {
    if (to.kind === "replace") {
      const answer = await replaceSecretValue(cloud, environmentId, {
        environmentId,
        ...to.target,
        value,
      });
      if (answer.outcome === "refused") return answer.message;
      const resolved = replaceOutcome(answer);
      return resolved.kind === "accepted" ? null : resolved.text;
    }
    const answer = await createSecretValue(cloud, environmentId, {
      name,
      value,
      destinationPatterns: [],
    });
    return answer.outcome === "created" ? null : secretNameTakenMessage(name);
  } catch (error) {
    if (error instanceof EnvironmentCloudError && error.kind === "invalid")
      return error.message;
    return to.kind === "replace"
      ? failedWriteLine(error, SECRET_REPLACE_UNCONFIRMED, REPLACE_FAILED)
      : failedWriteLine(
          error,
          secretCreateUnconfirmedMessage(name),
          SAVE_FAILED,
        );
  }
}

/** What an open secret card draws, and the presses it takes. */
export interface SecretAnswer {
  readonly view: SecretCardView;
  /** The secret is saved, and the computer has not answered yet. */
  readonly telling: boolean;
  readonly saving: boolean;
  readonly problem: string | null;
  /** Saves in the environment; resolves to whether it holds the value now. */
  readonly save: (to: EnvironmentSave, value: string) => Promise<boolean>;
  readonly keep: (environment: SecretEnvironment) => void;
  readonly retry: () => void;
}

export function useSecretAnswer({
  requestId,
  name,
  saved,
  enabled,
}: {
  requestId: string;
  name: string;
  saved: SavedSecrets | undefined;
  enabled: boolean;
}): SecretAnswer {
  const { computer } = useTranscript();
  const { remote, accountReads } = computer;
  const state = useStore(saved?.view ?? noSavedSecretsView);
  const { place, retry } = usePlace(
    enabled,
    state.environmentSecretsUsable === true,
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<{
    readonly on: EnvironmentSave["kind"];
    readonly line: string;
  } | null>(null);
  const changes = state.placeChanges;
  useEffect(() => {
    if (changes > 0) void fleetOf(computer).own.reread();
  }, [changes, computer]);
  const view = secretCardView({
    name,
    hostId: remote?.hostId ?? null,
    place,
    canTell: state.canTell,
  });
  const keep = ({ environmentId }: SecretEnvironment) =>
    saved?.tell(requestId, { environmentId, name });
  return {
    view,
    telling: state.telling.has(requestId),
    saving,
    problem: problem?.on === view.save?.kind ? (problem?.line ?? null) : null,
    keep,
    retry,
    save: async (to, value) => {
      if (accountReads === undefined) return false;
      setSaving(true);
      setProblem(null);
      const line = await write(accountReads, to, name, value);
      setSaving(false);
      if (line === null) {
        const { environmentId } = to.environment;
        if (remote !== null)
          void call(
            remote,
            "environment.readNow",
            { environmentId },
            null,
          ).catch(() => undefined);
        keep(to.environment);
        return true;
      }
      setProblem({ on: to.kind, line });
      retry();
      return false;
    },
  };
}
