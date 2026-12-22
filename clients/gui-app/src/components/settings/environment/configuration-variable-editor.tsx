import { useState, type ReactNode } from "react";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import {
  canonicalEnvOverrideKey,
  chooseEnvOverrideRow,
  envOverrideVarNameForHarness,
} from "@traycer/protocol/host/environment/env-override-key";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { configurationVariableValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  EnvOverrideEditor,
  type EnvOverrideValue,
} from "@/components/settings/panels/env-override-editor";
import { useCanEditConfiguration } from "./configuration-source";
import { useConfigurationName } from "./team-pick-label";
import {
  configurationItemDraft,
  failureInScope,
  pendingWriteInScope,
  sameConfigurationItemAddress,
  textWriteScope,
  type ConfigurationItemWrite,
  type ConfigurationItemWrites,
  type PendingItemWrite,
  type ConfigurationItemWriteFailure,
  type ConfigurationWriteScope,
} from "./configuration-item-writes";
import {
  ConfigurationItemWriteError,
  ConfigurationItemWriteStatus,
  ConfigurationPendingWriteStatus,
} from "./configuration-item-write-status";

const OS_LABELS = {
  linux: "Linux",
  macos: "macOS",
  windows: "Windows",
} as const;

function identity(item: Pick<ConfigurationItem, "key" | "os">): string {
  return JSON.stringify([item.key, item.os]);
}

function visibleName(key: string, providerId: string | null): string {
  if (providerId === null) return key;
  return envOverrideVarNameForHarness(key, providerId) ?? key;
}

function sameVariableAddress(
  left: Pick<ConfigurationItem, "kind" | "key" | "os">,
  right: Pick<ConfigurationItem, "kind" | "key" | "os">,
): boolean {
  if (left.kind !== right.kind) return false;
  const sameOs =
    left.os === right.os || (isAllOs(left.os) && isAllOs(right.os));
  if (!sameOs) return false;
  return left.kind === "env_override"
    ? canonicalEnvOverrideKey(left.key) === canonicalEnvOverrideKey(right.key)
    : left.key === right.key;
}

function deduplicateVariableRows(
  rows: readonly ConfigurationItem[],
  kind: "variable" | "env_override",
  writes: ConfigurationItemWrites,
): readonly ConfigurationItem[] {
  if (kind !== "env_override") return rows;
  const groups = new Map<string, ConfigurationItem[]>();
  for (const row of rows) {
    const bucketKey = JSON.stringify([
      canonicalEnvOverrideKey(row.key),
      isAllOs(row.os) ? "any" : row.os,
    ]);
    const group = groups.get(bucketKey) ?? [];
    group.push(row);
    groups.set(bucketKey, group);
  }
  const items: ConfigurationItem[] = [];
  for (const group of groups.values()) {
    // An unsaved edit stays on screen with the row it was typed on.
    const edited = group.find(
      (row) => configurationItemDraft(writes, row) !== null,
    );
    const shown = edited ?? chooseEnvOverrideRow(group, "projected");
    if (shown !== null) items.push(shown);
  }
  return items;
}

function pendingForRow(
  pending: PendingItemWrite | null,
  item: ConfigurationItem,
): PendingItemWrite | null {
  return pending !== null && sameConfigurationItemAddress(pending.write, item)
    ? pending
    : null;
}

function failureForRow(
  failure: ConfigurationItemWriteFailure | null,
  item: ConfigurationItem,
): ConfigurationItemWriteFailure | null {
  return failure !== null && sameConfigurationItemAddress(failure.write, item)
    ? failure
    : null;
}

function acceptedNewRow(
  pending: PendingItemWrite | null,
  items: readonly ConfigurationItem[],
  providerId: string | null,
): EnvOverrideValue | null {
  if (
    pending === null ||
    pending.accepted === null ||
    pending.write.original !== null ||
    pending.write.action !== "put" ||
    items.some((item) => sameVariableAddress(item, pending.write))
  )
    return null;
  return {
    key: visibleName(pending.write.key, providerId),
    value: configurationVariableValueSchema.parse(pending.write.value).value,
    identity: identity(pending.write),
    readOnly: true,
  };
}

interface VariableEditorProps {
  readonly items: readonly ConfigurationItem[];
  readonly kind: "variable" | "env_override";
  readonly os: EnvironmentOs;
  readonly providerId: string | null;
  readonly writes: ConfigurationItemWrites;
  readonly renderDetails: (item: ConfigurationItem) => ReactNode;
}

function useCreateDraftSelection(
  props: VariableEditorProps,
  scope: ConfigurationWriteScope,
  freshAddOpen: boolean,
) {
  const createDrafts = props.writes.drafts.filter(
    (draft) =>
      draft.original === null &&
      scope(draft) &&
      draft.os === props.os &&
      !props.items.some((item) => sameVariableAddress(item, draft)),
  );
  const draftIdentity = (draft: ConfigurationItemWrite): string =>
    JSON.stringify([props.kind, props.os, props.providerId, identity(draft)]);
  const [selected, setSelected] = useState<string | null>(null);
  const draft = freshAddOpen
    ? null
    : (createDrafts.find((entry) => draftIdentity(entry) === selected) ??
      createDrafts.at(0) ??
      null);
  const visibleIdentity = draft === null ? null : draftIdentity(draft);
  if (selected !== visibleIdentity) setSelected(visibleIdentity);
  return {
    draft,
    visibleIdentity,
    select: (write: ConfigurationItemWrite) =>
      setSelected(draftIdentity(write)),
  };
}

export function ConfigurationVariableEditor(
  props: VariableEditorProps,
): ReactNode {
  const canEdit = useCanEditConfiguration();
  const environmentName = useConfigurationName();
  const cloud = useEnvironmentCloud();
  const scope = textWriteScope(props.kind, props.os, props.providerId);
  const pending = pendingWriteInScope(props.writes, scope);
  const failure = failureInScope(props.writes, scope);
  const inventory = [...props.items];
  for (const write of [
    ...props.writes.drafts,
    ...(pending === null ? [] : [pending.write]),
  ]) {
    const original = write.original;
    if (
      original !== null &&
      !inventory.some(
        (item) =>
          sameConfigurationItemAddress(item, original) ||
          (write === pending?.write &&
            pending.accepted !== null &&
            sameConfigurationItemAddress(item, write)),
      )
    )
      inventory.push(original);
  }
  const items = deduplicateVariableRows(
    inventory.filter(scope),
    props.kind,
    props.writes,
  );
  const [freshAddOpen, setFreshAddOpen] = useState(false);
  const {
    draft: visibleNewDraft,
    visibleIdentity,
    select: selectNewDraft,
  } = useCreateDraftSelection(props, scope, freshAddOpen);
  const findItem = (entry: EnvOverrideValue | null): ConfigurationItem | null =>
    entry?.sourceItem ?? null;
  const makeWrite = (
    entry: EnvOverrideValue | null,
    key: string,
    value: string | null,
    action: "put" | "remove",
  ): ConfigurationItemWrite => {
    const original = findItem(entry);
    const canonicalKey =
      props.providerId === null ? key : `${props.providerId}:${key}`;
    const storedKey =
      original !== null &&
      (action === "remove" ||
        key === visibleName(original.key, props.providerId))
        ? original.key
        : canonicalKey;
    return {
      kind: props.kind,
      key: storedKey,
      os: original === null ? props.os : original.os,
      action,
      value: { value },
      original,
    };
  };
  const overrides = items.map((item) =>
    serviceRow(item, props, pending, failure),
  );
  const acceptedNew = acceptedNewRow(pending, items, props.providerId);
  if (acceptedNew !== null) overrides.unshift(acceptedNew);
  return (
    <EnvOverrideEditor
      onFreshAddOpenChange={setFreshAddOpen}
      overrides={overrides}
      disabled={props.writes.pending !== null}
      namePlaceholder="NODE_ENV"
      emptyLabel="No variables."
      rowNotes={new Map()}
      staleRefusal={null}
      service={{
        canEdit,
        saveLabel: `Save for ${environmentName}`,
        allowUnset: props.kind === "variable",
        scopeKey: JSON.stringify([
          props.kind,
          props.os,
          props.providerId,
          visibleIdentity,
        ]),
        renderDetails: (entry) => {
          const item = findItem(entry);
          return item === null ? null : props.renderDetails(item);
        },
        onCommit: (original, key, value) => {
          const write = makeWrite(original, key, value, "put");
          const item = findItem(original);
          if (item === null) selectNewDraft(write);
          const draft =
            item === null
              ? visibleNewDraft
              : configurationItemDraft(props.writes, item);
          if (draft !== null && !sameConfigurationItemAddress(draft, write))
            props.writes.discardDraft(draft);
          void props.writes.write(write);
        },
        onDelete: (original) => {
          void props.writes.write(
            makeWrite(original, original.key, original.value, "remove"),
          );
        },
        newDraft:
          visibleNewDraft === null
            ? null
            : {
                key: visibleName(visibleNewDraft.key, props.providerId),
                value: configurationVariableValueSchema.parse(
                  visibleNewDraft.value,
                ).value,
              },
        status: (
          <ConfigurationItemWriteStatus writes={props.writes} scope={scope} />
        ),
        newStatus: (
          <>
            <ConfigurationPendingWriteStatus
              write={
                pending?.accepted === null &&
                pending.write.original === null &&
                pending.write.os === props.os
                  ? pending.write
                  : null
              }
            />
            <ConfigurationItemWriteError
              failure={failure?.write.original === null ? failure : null}
            />
          </>
        ),
        captureOrigin: () => (cloud === null ? null : cloud()),
        onUnmountCommit: (original, value, origin) => {
          void props.writes.writeOnUnmount(
            makeWrite(original, original.key, value, "put"),
            origin,
          );
        },
        onDraftChange: (original, value) => {
          const item = findItem(original);
          const draft =
            item === null
              ? visibleNewDraft
              : configurationItemDraft(props.writes, item);
          if (draft !== null)
            props.writes.updateDraft({
              ...draft,
              value: { value },
            });
        },
        onDiscardDraft: (original) => {
          const item = findItem(original);
          const draft =
            item === null
              ? visibleNewDraft
              : configurationItemDraft(props.writes, item);
          if (draft !== null) props.writes.discardDraft(draft);
        },
      }}
    />
  );
}

function serviceRow(
  item: ConfigurationItem,
  props: VariableEditorProps,
  pending: PendingItemWrite | null,
  failure: ConfigurationItemWriteFailure | null,
): EnvOverrideValue {
  const draft = configurationItemDraft(props.writes, item);
  const rowPending = pendingForRow(pending, item);
  const accepted =
    rowPending !== null &&
    rowPending.accepted !== null &&
    rowPending.write.action === "put"
      ? rowPending.write
      : null;
  const rowFailure = failureForRow(failure, item);
  const shown = accepted === null ? item : accepted;
  const name = visibleName(
    accepted === null ? item.key : accepted.key,
    props.providerId,
  );
  const draftName =
    draft === null ? name : visibleName(draft.key, props.providerId);
  return {
    key: name,
    value: configurationVariableValueSchema.parse(shown.value).value,
    identity: identity(item),
    sourceItem: item,
    removable: props.items.some((current) =>
      sameConfigurationItemAddress(current, item),
    ),
    renderIdentity: JSON.stringify([
      identity(item),
      item.revision,
      rowPending !== null && rowPending.accepted !== null,
      draft !== null,
    ]),
    osLabel: isAllOs(props.os) && !isAllOs(item.os) ? OS_LABELS[item.os] : null,
    draft:
      draft === null
        ? null
        : {
            key: draftName,
            value: configurationVariableValueSchema.parse(draft.value).value,
          },
    status: (
      <>
        <ConfigurationPendingWriteStatus
          write={rowPending?.accepted === null ? rowPending.write : null}
        />
        <ConfigurationItemWriteError failure={rowFailure} />
      </>
    ),
  };
}
