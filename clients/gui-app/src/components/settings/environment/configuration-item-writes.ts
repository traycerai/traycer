import { useEffect, useMemo, useRef, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  isAllOs,
  sameConfigurationOs,
} from "@traycer-clients/shared/environment/configuration-item-os";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  canonicalEnvOverrideKey,
  chooseEnvOverrideRow,
  envOverrideVarNameForHarness,
} from "@traycer/protocol/host/environment/env-override-key";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import type { ConfigurationItemPutRefusal } from "@traycer-clients/shared/environment/configuration-settings";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import { isUntoldSaveFailure } from "@/lib/environment/settings-save-follow";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  configurationShellValueSchema,
  configurationVariableValueSchema,
} from "@/hooks/environment/team/configuration-item-values";
import { useConfigurationSource } from "./configuration-source";

export interface ConfigurationItemWrite {
  readonly kind: "variable" | "env_override" | "shell";
  readonly key: string;
  readonly os: ConfigurationItem["os"];
  readonly action: "put" | "remove";
  readonly value: ConfigurationItem["value"];
  /** The row the write was made over, or null for a new row. */
  readonly original: ConfigurationItem | null;
}

export interface ConfigurationItemWriteFailure {
  readonly write: ConfigurationItemWrite;
  readonly message: string;
}

interface AcceptedWrite {
  readonly revision: number | null;
  readonly checking: boolean;
  readonly readSucceeded: boolean;
}

export interface PendingItemWrite {
  readonly write: ConfigurationItemWrite;
  readonly accepted: AcceptedWrite | null;
}

interface ItemWriteState {
  readonly scope: string | null;
  readonly pending: PendingItemWrite | null;
  readonly changedAgain: ConfigurationItemWrite | null;
  readonly failure: ConfigurationItemWriteFailure | null;
  readonly drafts: readonly HeldDraft[];
}

interface HeldDraft {
  readonly write: ConfigurationItemWrite;
  /** First the revision the draft was typed over, then each out-of-date refusal's own. */
  readonly told: number | null;
  readonly typedAt: number | null;
  readonly submitted: ConfigurationItem["value"];
}

/**
 * The person's write sends at the revision they were last told about; an unmount
 * sends only unsubmitted text, at the revision in force when it was typed.
 */
export type ConfigurationWriteTrigger = "person" | "unmount";

export interface ConfigurationItemWrites {
  readonly pending: PendingItemWrite | null;
  readonly changedAgain: ConfigurationItemWrite | null;
  readonly failure: ConfigurationItemWriteFailure | null;
  readonly drafts: readonly ConfigurationItemWrite[];
  readonly checking: boolean;
  readonly write: (write: ConfigurationItemWrite) => Promise<void>;
  /** Nothing is sent once the sign-in its text was typed on (`typedOn`) has ended. */
  readonly writeOnUnmount: (
    write: ConfigurationItemWrite,
    typedOn: EnvironmentCloud | null,
  ) => Promise<void>;
  readonly retry: () => void;
  readonly updateDraft: (draft: ConfigurationItemWrite) => void;
  readonly discardDraft: (draft: ConfigurationItemWrite) => void;
}

type ItemsRead = Pick<
  UseQueryResult<readonly ConfigurationItem[], HostRpcError>,
  "data" | "isError" | "refetch"
>;

export function sameConfigurationItemAddress(
  left: Pick<ConfigurationItem, "kind" | "key" | "os">,
  right: Pick<ConfigurationItem, "kind" | "key" | "os">,
): boolean {
  return (
    left.kind === right.kind &&
    left.key === right.key &&
    sameConfigurationOs(left.os, right.os)
  );
}

/** The addresses one editor shows. Write state outside it is another editor's. */
export type ConfigurationWriteScope = (
  address: Pick<ConfigurationItem, "kind" | "key" | "os">,
) => boolean;

/** Text items of one kind: every OS under `any`, else one; one provider's keys when `providerId` is set. */
export function textWriteScope(
  kind: "variable" | "env_override",
  os: EnvironmentOs,
  providerId: string | null,
): ConfigurationWriteScope {
  return (address) =>
    address.kind === kind &&
    (isAllOs(os) || address.os === os) &&
    (providerId === null ||
      (kind === "env_override"
        ? envOverrideVarNameForHarness(address.key, providerId) !== null
        : address.key.startsWith(`${providerId}:`)));
}

/** The one shell item of one OS. */
export function shellWriteScope(os: EnvironmentOs): ConfigurationWriteScope {
  return (address) =>
    sameConfigurationItemAddress(address, {
      kind: "shell",
      key: "shell",
      os,
    });
}

export function pendingWriteInScope(
  writes: ConfigurationItemWrites,
  scope: ConfigurationWriteScope,
): PendingItemWrite | null {
  return writes.pending !== null && scope(writes.pending.write)
    ? writes.pending
    : null;
}

function writeFailure(
  write: ConfigurationItemWrite,
  error: unknown,
): ConfigurationItemWriteFailure | null {
  if (isUntoldSaveFailure(error)) return null;
  return {
    write,
    message: error instanceof Error ? error.message : String(error),
  };
}

export function failureInScope(
  writes: ConfigurationItemWrites,
  scope: ConfigurationWriteScope,
): ConfigurationItemWriteFailure | null {
  return writes.failure !== null && scope(writes.failure.write)
    ? writes.failure
    : null;
}

export function configurationItemDraft(
  writes: ConfigurationItemWrites,
  address: Pick<ConfigurationItem, "kind" | "key" | "os">,
): ConfigurationItemWrite | null {
  return (
    writes.drafts.find((draft) =>
      sameConfigurationItemAddress(draft, address),
    ) ?? null
  );
}

function heldAt(
  drafts: readonly HeldDraft[],
  write: ConfigurationItemWrite,
): HeldDraft | undefined {
  return drafts.find((held) => sameConfigurationItemAddress(held.write, write));
}

function withoutHeld(
  drafts: readonly HeldDraft[],
  write: ConfigurationItemWrite,
): readonly HeldDraft[] {
  return drafts.filter(
    (held) => !sameConfigurationItemAddress(held.write, write),
  );
}

function submitDraft(
  drafts: readonly HeldDraft[],
  write: ConfigurationItemWrite,
  revision: number | null,
): readonly HeldDraft[] {
  if (write.action === "remove") return drafts;
  const held = heldAt(drafts, write);
  return [
    ...withoutHeld(drafts, write),
    held === undefined
      ? { write, told: revision, typedAt: revision, submitted: write.value }
      : { ...held, write, submitted: write.value },
  ];
}

/** A remove's refusal is always its own row's. */
function removeRefusal(
  result: EnvironmentConfigurationItemWriteResponse,
): EnvironmentConfigurationItemWriteResponse & ConfigurationItemPutRefusal {
  return {
    ...result,
    refusedAt: result.outcome === "conflict" ? "key" : null,
  };
}

/** The revision a refusal tells the draft to send at next, or undefined to keep the one it holds. */
function refusalRevision(
  result: EnvironmentConfigurationItemWriteResponse &
    ConfigurationItemPutRefusal,
): number | null | undefined {
  if (result.outcome !== "conflict") return undefined;
  return result.current?.revision ?? null;
}

/** Never a revision a newer read put in the row unseen, so a change since is refused. */
function writeBasis(
  asked: ConfigurationItemWrite,
  trigger: ConfigurationWriteTrigger,
  drafts: readonly HeldDraft[],
): {
  readonly write: ConfigurationItemWrite;
  readonly revision: number | null;
} | null {
  const held = heldAt(drafts, asked);
  if (held === undefined)
    return { write: asked, revision: asked.original?.revision ?? null };
  const write = { ...asked, original: held.write.original };
  if (!sameConfigurationItemAddress(write, held.write))
    return { write, revision: null };
  if (trigger === "person") return { write, revision: held.told };
  if (JSON.stringify(asked.value) === JSON.stringify(held.submitted))
    return null;
  return { write, revision: held.typedAt };
}

function acceptedValueMatches(
  write: ConfigurationItemWrite,
  row: ConfigurationItem,
): boolean {
  if (write.kind === "shell") {
    const accepted = configurationShellValueSchema.parse(write.value);
    const read = configurationShellValueSchema.parse(row.value);
    return (
      accepted.path === read.path &&
      JSON.stringify(accepted.args) === JSON.stringify(read.args)
    );
  }
  return (
    configurationVariableValueSchema.parse(write.value).value ===
    configurationVariableValueSchema.parse(row.value).value
  );
}

function reconciliation(
  pending: PendingItemWrite,
  items: readonly ConfigurationItem[],
): "waiting" | "confirmed" | "changed" {
  const receipt = pending.accepted;
  if (receipt === null) return "waiting";
  const row = items.find((item) =>
    sameConfigurationItemAddress(item, pending.write),
  );
  if (row === undefined)
    return pending.write.action === "remove" && receipt.readSucceeded
      ? "confirmed"
      : "waiting";
  if (receipt.revision === null) {
    if (
      pending.write.action === "remove" ||
      !receipt.readSucceeded ||
      row.revision <= (pending.write.original?.revision ?? -1)
    )
      return "waiting";
    return acceptedValueMatches(pending.write, row) ? "confirmed" : "changed";
  }
  if (row.revision < receipt.revision) return "waiting";
  if (pending.write.action === "remove")
    return row.revision > receipt.revision ? "changed" : "waiting";
  return acceptedValueMatches(pending.write, row) ? "confirmed" : "changed";
}

function conflictingEnvOverrideAlias(
  items: readonly ConfigurationItem[] | undefined,
  write: ConfigurationItemWrite,
): ConfigurationItem | null {
  if (
    items === undefined ||
    write.action !== "put" ||
    write.kind !== "env_override"
  ) {
    return null;
  }
  const isCreateOrRenameTarget =
    write.original === null ||
    !sameConfigurationItemAddress(write, write.original);
  if (!isCreateOrRenameTarget) return null;
  const canonical = canonicalEnvOverrideKey(write.key);
  const matches = items.filter(
    (item) =>
      item.kind === "env_override" &&
      canonicalEnvOverrideKey(item.key) === canonical &&
      sameConfigurationOs(item.os, write.os) &&
      (write.original === null ||
        !sameConfigurationItemAddress(item, write.original)),
  );
  const winner = chooseEnvOverrideRow(matches, "projected");
  return winner !== null && winner.key !== write.key ? winner : null;
}

/** Submitted drafts survive reads; accepted receipts release only after authoritative readback. */
export function useConfigurationItemWrites(
  query: ItemsRead,
  onOutcome: (result: EnvironmentConfigurationItemWriteResponse) => void,
): ConfigurationItemWrites {
  const source = useConfigurationSource();
  const scope = source.kind === "pool" ? source.environmentId : null;
  const { put, remove, armOrigin } = useConfigurationItemMutations();
  const [state, setState] = useState<ItemWriteState>({
    scope,
    pending: null,
    changedAgain: null,
    failure: null,
    drafts: [],
  });
  const active = useRef<ConfigurationItemWrite | null>(null);
  const attempt = useRef(0);
  if (state.scope !== scope) {
    setState({
      scope,
      pending: null,
      changedAgain: null,
      failure: null,
      drafts: [],
    });
  }
  const pending = state.scope === scope ? state.pending : null;
  if (
    pending?.accepted !== null &&
    pending !== null &&
    !query.isError &&
    query.data !== undefined
  ) {
    const result = reconciliation(pending, query.data);
    if (result !== "waiting") {
      setState({
        ...state,
        pending: null,
        changedAgain: result === "changed" ? pending.write : null,
      });
    }
  }
  useEffect(() => {
    if (pending === null) active.current = null;
  }, [pending]);
  useEffect(
    () => () => {
      active.current = null;
      attempt.current += 1;
    },
    [scope],
  );
  const readLatest = async (
    write: ConfigurationItemWrite,
    cancelRefetch: boolean,
  ): Promise<void> => {
    const currentAttempt = ++attempt.current;
    const updateRead = (checking: boolean, readSucceeded: boolean): void => {
      if (currentAttempt !== attempt.current) return;
      setState((current) => {
        const pending = current.pending;
        if (
          current.scope !== scope ||
          pending?.write !== write ||
          pending.accepted === null
        )
          return current;
        return {
          ...current,
          pending: {
            write,
            accepted: { ...pending.accepted, checking, readSucceeded },
          },
        };
      });
    };
    updateRead(true, false);
    try {
      const result = await query.refetch({ cancelRefetch });
      updateRead(false, !result.isError);
    } catch {
      updateRead(false, false);
    }
  };

  const retry = (): void => {
    if (pending?.accepted !== null && pending !== null)
      void readLatest(pending.write, true);
  };
  const bounded = useBoundedRead({
    isPending: pending?.accepted?.checking === true,
    isError: false,
    refetch: () => {
      retry();
      return Promise.resolve();
    },
  });
  const updateDraft = (draft: ConfigurationItemWrite): void => {
    setState((current) => {
      const held = heldAt(current.drafts, draft);
      if (current.scope !== scope || held === undefined) return current;
      return {
        ...current,
        drafts: [
          ...withoutHeld(current.drafts, draft),
          { ...held, write: draft, typedAt: held.told },
        ],
      };
    });
  };
  const discardDraft = (draft: ConfigurationItemWrite): void => {
    setState((current) =>
      current.scope !== scope || current.pending !== null
        ? current
        : {
            ...current,
            drafts: withoutHeld(current.drafts, draft),
            failure:
              current.failure !== null &&
              sameConfigurationItemAddress(current.failure.write, draft)
                ? null
                : current.failure,
          },
    );
  };
  const send = async (
    asked: ConfigurationItemWrite,
    trigger: ConfigurationWriteTrigger,
    typedOn: EnvironmentCloud | null,
  ): Promise<void> => {
    if (source.kind !== "pool" || active.current !== null) return;
    // Abandoned silently once the sign-in it was typed on has ended.
    if (
      trigger === "unmount" &&
      (typedOn === null || !typedOn.onOriginSignIn())
    )
      return;
    const basis = writeBasis(asked, trigger, state.drafts);
    if (basis === null) return;
    const { write, revision } = basis;
    const existingAlias = conflictingEnvOverrideAlias(query.data, write);
    if (existingAlias !== null) {
      const conflict: EnvironmentConfigurationItemWriteResponse &
        ConfigurationItemPutRefusal = {
        outcome: "conflict",
        current: {
          revision: existingAlias.revision,
          changedBy: null,
          changedAt: existingAlias.updatedAt,
        },
        refusedAt: "key",
      };
      onOutcome(conflict);
      // The row it met may itself be out of date.
      void query.refetch();
      const draftWrite: ConfigurationItemWrite =
        write.original === null
          ? { ...write, key: existingAlias.key, os: existingAlias.os }
          : write;
      setState((current) =>
        current.scope !== scope
          ? current
          : {
              ...current,
              pending: null,
              changedAgain: null,
              failure: null,
              drafts: [
                ...withoutHeld(withoutHeld(current.drafts, write), draftWrite),
                {
                  write: draftWrite,
                  told: existingAlias.revision,
                  typedAt: revision,
                  submitted: write.value,
                },
              ],
            },
      );
      return;
    }
    active.current = write;
    // Submitted drafts survive a failed or refused write and any read that
    // remounts its editor.
    setState((current) => ({
      ...current,
      scope,
      pending: { write, accepted: null },
      changedAgain: null,
      failure: null,
      drafts: submitDraft(current.drafts, write, revision),
    }));
    const request = {
      environmentId: source.environmentId,
      kind: write.kind,
      key: write.key,
      os: write.os,
      revision,
    };
    let result: EnvironmentConfigurationItemWriteResponse &
      ConfigurationItemPutRefusal;
    try {
      armOrigin(trigger === "unmount" ? typedOn : null);
      result =
        write.action === "put"
          ? await put.mutateAsync({
              ...request,
              value: write.value,
              from: null,
            })
          : removeRefusal(await remove.mutateAsync(request));
    } catch (error) {
      const failure = writeFailure(write, error);
      setState((current) =>
        current.scope !== scope || current.pending?.write !== write
          ? current
          : { ...current, pending: null, failure },
      );
      if (active.current === write) active.current = null;
      return;
    }
    if (active.current !== write) return;
    onOutcome(result);
    if (result.outcome !== "saved") {
      active.current = null;
      const told = refusalRevision(result);
      setState((current) => {
        if (current.scope !== scope) return current;
        const held = heldAt(current.drafts, write);
        return {
          ...current,
          pending: null,
          drafts:
            held === undefined || told === undefined
              ? current.drafts
              : [...withoutHeld(current.drafts, write), { ...held, told }],
        };
      });
      return;
    }
    setState((current) => ({
      ...current,
      scope,
      pending: {
        write,
        accepted: {
          revision: result.revision,
          checking: true,
          readSucceeded: false,
        },
      },
      changedAgain: null,
      failure: null,
      drafts: withoutHeld(current.drafts, write),
    }));
    void readLatest(write, false);
  };
  const drafts = useMemo(
    () => state.drafts.map((held) => held.write),
    [state.drafts],
  );
  return {
    pending,
    changedAgain: state.changedAgain,
    failure: state.failure,
    drafts,
    updateDraft,
    discardDraft,
    checking: bounded.pending,
    write: (write) => send(write, "person", null),
    writeOnUnmount: (write, typedOn) => send(write, "unmount", typedOn),
    retry: bounded.retry,
  };
}
