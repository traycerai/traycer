import { useLayoutEffect, useRef, useState } from "react";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type {
  ProviderCliState,
  ProviderManagedVersions,
  ProviderPackVersion,
} from "@traycer/protocol/host/provider-schemas";
import { useHostLease } from "@/hooks/host/use-host-lease";
import {
  readHostReadiness,
  useReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { versionDeleteEligibility } from "./provider-pack-version-manager-model";
import type { ProviderPackVersionManagerPanelProps } from "./provider-pack-version-manager-panel";
import type { VersionManagerPanelToken } from "./provider-pack-version-manager-presence";

type Selection = {
  readonly panel: VersionManagerPanelToken;
  readonly viewer: string | null;
  readonly checked: readonly ProviderPackVersion[];
};

function candidates(
  versions: ProviderManagedVersions,
  refused: readonly { readonly version: string }[],
): ReadonlyMap<string, ProviderPackVersion> {
  const rejected = new Set(refused.map((entry) => entry.version));
  const eligible = versions.available.filter(
    (row) =>
      row.version !== versions.pinnedVersion &&
      row.certification === "eligible" &&
      versionDeleteEligibility(row).allowed &&
      !(
        row.installState.status === "unusable" &&
        row.installState.reason === "condemned"
      ) &&
      !rejected.has(row.version),
  );
  return new Map(eligible.map((row) => [row.version, row]));
}

// The list gives no installation id. Discard a tick on any observable change
// to the copy, even if the replacement would itself be eligible.
export function sameVersionCopy(
  before: ProviderPackVersion,
  row: ProviderPackVersion | undefined,
): boolean {
  return (
    row !== undefined &&
    before.current === row.current &&
    before.certification === row.certification &&
    before.sizeBytes === row.sizeBytes &&
    before.recommended === row.recommended &&
    before.installState.status === row.installState.status &&
    (before.installState.status !== "unusable" ||
      (row.installState.status === "unusable" &&
        before.installState.reason === row.installState.reason))
  );
}

type SelectionPanel = ProviderPackVersionManagerPanelProps & {
  readonly retainsVersions: boolean;
};

function useSelectionAccess(props: SelectionPanel, enabled: boolean) {
  const { client, hostId } = props;
  const {
    canExecute,
    hostId: target,
    requestContextUserId: viewer,
  } = useReactiveHostReadiness(client);
  const lease = useHostLease(hostId);
  const available =
    enabled &&
    props.retainsVersions &&
    props.environmentPin === null &&
    canExecute &&
    target === hostId &&
    (lease === null || lease.status === "ready");
  return { viewer, available };
}

export function useVersionSelection(
  props: SelectionPanel,
  panel: VersionManagerPanelToken,
  enabled: boolean,
  remove: (request: {
    packId: string;
    version: string;
    dispatchSignal: AbortSignal;
  }) => Promise<void>,
) {
  const { client, hostId, packId } = props;
  const { viewer, available } = useSelectionAccess(props, enabled);
  const eligible: ReadonlyMap<string, ProviderPackVersion> = available
    ? candidates(props.managedVersions, props.refusedVersions)
    : new Map();
  const [selection, setSelection] = useState<Selection | null>(null);
  // Keep the original confirmation mounted while the refreshed list changes.
  const slot = useWriteSlot<string>();
  const offered = eligible.size >= 2;
  const checked =
    selection?.checked.filter((row) =>
      sameVersionCopy(row, eligible.get(row.version)),
    ) ?? [];
  if (selection !== null) {
    if (
      !available ||
      (!offered && slot.holder === null) ||
      selection.panel !== panel ||
      selection.viewer !== viewer
    ) {
      setSelection(null);
    } else if (checked.length !== selection.checked.length) {
      setSelection({ ...selection, checked });
    }
  }

  // Losing access even briefly retires this run. Only dispatch is guarded:
  // the hook still owns delivery of answers to requests already sent.
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    active.current = controller;
    return () => {
      controller.abort();
      active.current = null;
    };
  }, [available, panel, viewer]);

  const checkedVersions = new Set(checked.map((row) => row.version));
  const latest = useRef(checkedVersions);
  useLayoutEffect(() => {
    latest.current = checkedVersions;
  });

  async function confirm(
    readPack: () => Promise<ProviderCliState | undefined>,
    onReadFailure: (version: string) => void,
  ): Promise<void> {
    const lifetime = active.current;
    if (lifetime === null || checked.length < 2) return;
    const release = slot.take(String(checked.length));
    if (release === null) return;
    const current = () => {
      const live = readHostReadiness(client);
      return (
        !lifetime.signal.aborted &&
        live.canExecute &&
        live.hostId === hostId &&
        live.requestContextUserId === viewer
      );
    };
    try {
      const remaining = new Set(checked);
      for (const row of remaining) {
        if (!current()) break;
        const fresh = await readPack().catch(() => undefined);
        if (!current()) break;
        if (!fresh?.managedVersions) {
          onReadFailure(row.version);
          break;
        }
        const offeredNow = candidates(
          fresh.managedVersions,
          fresh.macosRequirement?.refusedVersions ?? [],
        );
        remaining.forEach((item) => {
          if (!sameVersionCopy(item, offeredNow.get(item.version)))
            remaining.delete(item);
        });
        const canSend = () =>
          current() && remaining.has(row) && latest.current.has(row.version);
        if (!canSend()) continue;
        const dispatchSignal = guardHostDispatch(
          AbortSignal.any([lifetime.signal]),
          canSend,
        );
        await remove({
          packId,
          version: row.version,
          dispatchSignal,
        });
      }
    } catch {
      // A lost reply is ambiguous. Never replay it or send the tail.
      // The mutation hook reports transport errors, including after close.
    }
    if (active.current === lifetime) setSelection(null);
    release();
  }

  return {
    offered,
    selecting: selection !== null,
    confirmationCount:
      selection === null
        ? null
        : (slot.holder ??
          (checked.length >= 2 ? String(checked.length) : null)),
    isPending: slot.holder !== null,
    toggle: () =>
      setSelection(selection === null ? { panel, viewer, checked: [] } : null),
    selectable: (row: ProviderPackVersion) =>
      offered && selection !== null && eligible.has(row.version),
    checkedVersions,
    change: (row: ProviderPackVersion, tick: boolean) => {
      setSelection((previous) => {
        if (previous === null) return null;
        const other = previous.checked.filter(
          (item) => item.version !== row.version,
        );
        return { ...previous, checked: tick ? [...other, row] : other };
      });
    },
    confirm,
  };
}
