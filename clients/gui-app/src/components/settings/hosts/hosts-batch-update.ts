import { invalidateListAfterMutation } from "@/lib/list-reads";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostUpdateStoreFloorRefusal } from "@traycer/protocol/host/maintenance/schemas";
import type {
  HostVersionPolicyResult,
  UpdateHostVersionPolicyFetchResult,
} from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import {
  compareSemver,
  normalizeSemver,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import { hostPolicyWritable } from "@/hooks/auth/use-host-policy-write-route";
import {
  onPressedSignIn,
  pressedSignInEnded,
  useAuthSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import {
  recordAnsweredVersionPolicy,
  type AnsweredVersionPolicy,
} from "@/hooks/environment/answered-version-policies";
import { refreshEnvironmentHostLists } from "@/hooks/environment/environment-host-list-key";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  warrantsFastPoll,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";
import {
  authMutationKeys,
  authQueryKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

type HostBinding = HostRuntimeBinding<HostRpcRegistry>;

export const BATCH_UPDATE_CONCURRENCY = 6;

const SIGN_IN_ENDED_DETAIL = "Sign-in ended before this host could be updated.";

/** Writes one target's answered version policy onto the cached host lists. */
type RecordAnsweredPolicy = (
  hostId: string,
  policy: AnsweredVersionPolicy,
) => void;

export type HostBatchUpdateState =
  | { readonly kind: "already-updating" }
  | { readonly kind: "updating" }
  | { readonly kind: "queued-resume" }
  | { readonly kind: "queued-checkin" }
  | { readonly kind: "waiting-busy" }
  | { readonly kind: "failed"; readonly detail: string };

export interface HostBatchUpdateTargetResult {
  readonly hostId: string;
  readonly hostName: string;
  readonly targetVersion: string;
  readonly state: HostBatchUpdateState;
}

export interface HostBatchUpdateReceipt {
  readonly targetVersion: string;
  readonly results: readonly HostBatchUpdateTargetResult[];
}

export interface HostBatchUpdateTarget extends HostListRowItem {
  readonly targetVersion: string;
}

export interface HostBatchUpdateRequest {
  readonly targets: readonly HostBatchUpdateTarget[];
  readonly targetVersion: string;
}

function describeStoreFloorRefusal(
  storeFloor: HostUpdateStoreFloorRefusal,
): string {
  if (storeFloor.kind === "blocked") {
    return "Blocked by newer chat stores on disk — review on host";
  }
  return "Chat store compatibility couldn't be verified — review on host";
}

function unwrapPolicyResult(
  result: UpdateHostVersionPolicyFetchResult,
): HostVersionPolicyResult {
  if (result.kind === "ok") return result.result;
  if (result.kind === "not-found") {
    throw new Error("This host is no longer available.");
  }
  if (result.kind === "invalid") {
    throw new Error("That update wasn't valid.");
  }
  if (result.kind === "unauthorized") {
    throw new Error("Sign in again to try that.");
  }
  throw new Error("Couldn't reach Traycer to update this host.");
}

async function writeTargetVersionPolicy(
  binding: HostBinding,
  target: HostListRowItem,
  version: string,
): Promise<HostVersionPolicyResult> {
  if (target.policyRoute.kind === "sandbox") {
    const res = await binding.auth.updateSandboxVersionPolicy(
      target.policyRoute.sandboxId,
      {
        updatePolicy: undefined,
        desiredVersion: version,
        force: undefined,
      },
    );
    if (res.kind !== "ok") {
      throw new Error(sandboxFailureMessage(res));
    }
    return res.result;
  }
  if (target.policyRoute.kind === "registry") {
    const res = await binding.auth.updateHostVersionPolicy(target.hostId, {
      updatePolicy: undefined,
      desiredVersion: version,
      force: undefined,
    });
    return unwrapPolicyResult(res);
  }
  throw new Error("You don't have permission to update this host.");
}

function makeTargetResult(
  target: HostListRowItem,
  version: string,
  state: HostBatchUpdateState,
): HostBatchUpdateTargetResult {
  return {
    hostId: target.hostId,
    hostName: target.displayLabel,
    targetVersion: version,
    state,
  };
}

async function updateSandboxBatchTarget(
  binding: HostBinding,
  target: HostListRowItem,
  version: string,
  recordAnswer: RecordAnsweredPolicy,
): Promise<HostBatchUpdateTargetResult> {
  try {
    recordAnswer(
      target.hostId,
      await writeTargetVersionPolicy(binding, target, version),
    );
    const kind =
      target.sandboxBucket === "suspended" ? "queued-resume" : "updating";
    return makeTargetResult(target, version, { kind });
  } catch (err) {
    const detail =
      err instanceof Error ? err.message : "Couldn't update sandbox policy.";
    return makeTargetResult(target, version, { kind: "failed", detail });
  }
}

async function tryDirectOnlineComputerInstall(
  binding: HostBinding,
  target: HostListRowItem,
  version: string,
): Promise<HostBatchUpdateTargetResult | "dispatch-indeterminate" | null> {
  if (!target.isOnline) return null;
  const client = resolveNamedHostClient(binding, target.hostId);
  if (client === null) return null;
  try {
    const answer = await client.request("host.update.install", {
      version,
      force: false,
      acceptStoreFormatLoss: false,
    });
    switch (answer.outcome) {
      case "accepted":
        return makeTargetResult(target, version, { kind: "updating" });
      case "already-updating":
        return makeTargetResult(target, version, { kind: "already-updating" });
      case "dispatch-indeterminate":
        return answer.outcome;
      case "externally-managed":
        return makeTargetResult(target, version, {
          kind: "failed",
          detail: "Updates are managed outside Traycer",
        });
      case "cli-unavailable":
        return makeTargetResult(target, version, {
          kind: "failed",
          detail: "Traycer CLI isn't available on this host",
        });
      case "cli-failed": {
        const detail =
          answer.storeFloor !== null
            ? describeStoreFloorRefusal(answer.storeFloor)
            : (answer.reason ?? "Updater exited before starting");
        return makeTargetResult(target, version, { kind: "failed", detail });
      }
    }
  } catch {
    return null;
  }
}

interface UpdateSingleBatchTargetInput {
  readonly binding: HostBinding;
  readonly target: HostBatchUpdateTarget;
  readonly recordAnswer: RecordAnsweredPolicy;
  readonly blockedReason: () => string | null;
}

async function updateSingleBatchTarget(
  input: UpdateSingleBatchTargetInput,
): Promise<HostBatchUpdateTargetResult> {
  const { binding, target, recordAnswer, blockedReason } = input;
  const version = target.targetVersion;
  const blocked = blockedReason();
  if (blocked !== null) {
    return makeTargetResult(target, version, {
      kind: "failed",
      detail: blocked,
    });
  }
  if (target.kind === "sandbox") {
    return updateSandboxBatchTarget(binding, target, version, recordAnswer);
  }
  // An online computer installs first. A refused install writes nothing, so
  // the computer stays offered and its host never retries the refused
  // version. One that installs, or that could not be asked, gets the version
  // written, and that answer takes it out of the count.
  const direct = await tryDirectOnlineComputerInstall(binding, target, version);
  const result = direct === "dispatch-indeterminate" ? null : direct;
  if (result?.state.kind === "failed") return result;

  // Only an accepted install confirms this version independently of the policy.
  const policyFailure = (detail: string): HostBatchUpdateTargetResult => {
    if (result?.state.kind === "updating") return result;
    return makeTargetResult(target, version, {
      kind: "failed",
      detail:
        direct === "dispatch-indeterminate"
          ? `Couldn't confirm the install. ${detail}`
          : detail,
    });
  };
  const policyBlocked = blockedReason();
  if (policyBlocked !== null) return policyFailure(policyBlocked);
  let answered: HostVersionPolicyResult;
  try {
    answered = await writeTargetVersionPolicy(binding, target, version);
  } catch (err) {
    return policyFailure(
      err instanceof Error ? err.message : "Couldn't update this host.",
    );
  }
  recordAnswer(target.hostId, answered);
  return (
    result ?? makeTargetResult(target, version, { kind: "queued-checkin" })
  );
}

export function useHostsBatchUpdateMutation(
  canConfirmBatch: boolean,
): UseMutationResult<HostBatchUpdateReceipt, Error, HostBatchUpdateRequest> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const canConfirmNow = useLiveFlag(canConfirmBatch);
  const press = useAuthSavePress(binding === null ? null : binding.auth);

  return usePressCapturedMutation<
    HostBatchUpdateReceipt,
    Error,
    HostBatchUpdateRequest,
    PressedCloudSave
  >(press, {
    mutationKey: authMutationKeys.updateHostVersionPolicyBatch(userId),
    mutationFn: (request, pressed) =>
      onPressedSignIn(
        pressed,
        "hosts.updateVersionPolicyBatch",
        "Couldn't update these hosts.",
        async (): Promise<HostBatchUpdateReceipt> => {
          if (binding === null) {
            throw new Error("Sign in to update these hosts.");
          }
          if (!canConfirmNow()) {
            throw new Error("You don't have permission to update these hosts.");
          }
          const { targets, targetVersion } = request;
          const sameSignIn = (): boolean =>
            !pressedSignInEnded(pressed) &&
            (useAuthStore.getState().contextMetadata?.userId ?? null) ===
              userId;
          const blockedReason = (): string | null => {
            if (!sameSignIn()) return SIGN_IN_ENDED_DETAIL;
            return canConfirmNow()
              ? null
              : "You don't have permission to update this host.";
          };
          const recordAnswer: RecordAnsweredPolicy = (hostId, policy) => {
            recordAnsweredVersionPolicy(
              queryClient,
              hostId,
              policy,
              sameSignIn,
            );
          };
          const eligible = targets.filter((target) =>
            hostPolicyWritable(target.policyRoute),
          );
          const out = new Array<HostBatchUpdateTargetResult | undefined>(
            eligible.length,
          );
          let cursor = 0;

          const runWorker = async (): Promise<void> => {
            while (cursor < eligible.length) {
              const index = cursor;
              cursor += 1;
              const target = eligible[index];
              out[index] = await updateSingleBatchTarget({
                binding,
                target,
                recordAnswer,
                blockedReason,
              });
            }
          };

          const workers = Math.min(BATCH_UPDATE_CONCURRENCY, eligible.length);
          await Promise.all(Array.from({ length: workers }, () => runWorker()));

          return {
            targetVersion,
            results: eligible.flatMap((_, idx) => {
              const res = out[idx];
              return res === undefined ? [] : [res];
            }),
          };
        },
      ),
    onSettled: () => {
      if (binding === null) return;
      const currentUserId =
        useAuthStore.getState().contextMetadata?.userId ?? null;
      if (currentUserId !== userId) return;
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHosts(binding.auth, currentUserId),
      });
      void invalidateListAfterMutation(queryClient, {
        queryKey: sandboxQueryKeys.list(binding.auth, currentUserId),
      });
      refreshEnvironmentHostLists(queryClient);
    },
    onError: (error) => {
      toastFromAuthError(error, "Couldn't update these hosts.");
    },
  });
}

type BatchItemBucket = HostBatchUpdateState | { readonly kind: "updated" };

function classifyBatchReceiptItem(
  item: HostBatchUpdateTargetResult,
  liveRow: HostListRowItem | undefined,
  view: FleetUpdateView,
): BatchItemBucket {
  if (item.state.kind === "failed") return item.state;
  if ((compareSemver(liveRow?.currentVersion, item.targetVersion) ?? -1) >= 0) {
    return { kind: "updated" };
  }
  if (
    item.state.kind === "queued-resume" &&
    liveRow?.sandboxBucket !== "awake"
  ) {
    return item.state;
  }
  return classifyInstallProgress(item, view, liveRow?.kind === "sandbox");
}

function classifyInstallProgress(
  item: HostBatchUpdateTargetResult,
  view: FleetUpdateView,
  isSandbox: boolean,
): HostBatchUpdateState {
  const fallback: HostBatchUpdateState =
    item.state.kind === "queued-resume" ? { kind: "updating" } : item.state;
  // The fleet view can still describe a previous attempt.
  if (
    isSandbox ||
    item.state.kind === "updating" ||
    item.state.kind === "already-updating" ||
    item.state.kind === "queued-checkin"
  ) {
    if (
      view.qualified ||
      normalizeSemver(view.targetVersion) !== item.targetVersion
    ) {
      return fallback;
    }
    if (view.kind === "updating" || warrantsFastPoll(view)) {
      return { kind: "updating" };
    }
  }
  if (view.kind === "waiting-for-work" || view.kind === "waiting-to-activate") {
    return { kind: "waiting-busy" };
  }
  if (view.kind === "failed") {
    return { kind: "failed", detail: "Update failed on host" };
  }
  return fallback;
}

function formatBatchSummaryParts(counts: {
  readonly updated: number;
  readonly updating: number;
  readonly busy: number;
  readonly waitingBusy: number;
  readonly queuedResume: number;
  readonly queuedCheckin: number;
  readonly failed: number;
}): string {
  const parts: string[] = [];
  if (counts.updated > 0) parts.push(`${counts.updated} updated`);
  if (counts.updating > 0) parts.push(`${counts.updating} updating`);
  if (counts.busy > 0) parts.push(`${counts.busy} busy`);
  if (counts.waitingBusy > 0) {
    parts.push(`${counts.waitingBusy} waiting on busy sessions`);
  }
  if (counts.queuedResume > 0) {
    const clause = counts.queuedResume === 1 ? "it resumes" : "they resume";
    parts.push(`${counts.queuedResume} when ${clause}`);
  }
  if (counts.queuedCheckin > 0) {
    parts.push(`${counts.queuedCheckin} queued for check-in`);
  }
  if (counts.failed > 0) {
    parts.push(`${counts.failed} failed`);
  }
  return parts.join(" · ");
}

export function formatBatchUpdateHeaderSummary(input: {
  readonly receipt: HostBatchUpdateReceipt;
  readonly rowsById: ReadonlyMap<string, HostListRowItem>;
  readonly updateViewForHost: (hostId: string) => FleetUpdateView;
}): {
  readonly text: string;
  readonly failures: ReadonlyArray<{
    readonly hostName: string;
    readonly detail: string;
  }>;
} {
  let updated = 0;
  let updating = 0;
  let busy = 0;
  let waitingBusy = 0;
  let queuedResume = 0;
  let queuedCheckin = 0;
  const failures: Array<{
    readonly hostName: string;
    readonly detail: string;
  }> = [];

  for (const item of input.receipt.results) {
    const bucket = classifyBatchReceiptItem(
      item,
      input.rowsById.get(item.hostId),
      input.updateViewForHost(item.hostId),
    );
    switch (bucket.kind) {
      case "updated":
        updated += 1;
        break;
      case "updating":
        updating += 1;
        break;
      case "already-updating":
        busy += 1;
        break;
      case "waiting-busy":
        waitingBusy += 1;
        break;
      case "queued-resume":
        queuedResume += 1;
        break;
      case "queued-checkin":
        queuedCheckin += 1;
        break;
      case "failed":
        failures.push({ hostName: item.hostName, detail: bucket.detail });
        break;
    }
  }

  return {
    text: formatBatchSummaryParts({
      updated,
      updating,
      busy,
      waitingBusy,
      queuedResume,
      queuedCheckin,
      failed: failures.length,
    }),
    failures,
  };
}
