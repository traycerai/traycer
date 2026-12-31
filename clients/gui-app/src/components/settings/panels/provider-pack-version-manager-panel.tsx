import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from "react";
import {
  Check,
  Download,
  RotateCw,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ProviderManagedVersions,
  ProviderCliState,
  ProvidersListResponse,
  ProvidersRemovePackVersionResponse,
  ProviderMacosRequirement,
  ProviderPackVersion,
} from "@traycer/protocol/host/provider-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { hostOsOfPlatform } from "@traycer/protocol/host/environment/host-os";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useQueryClient } from "@tanstack/react-query";
import { sameVersionCopy, useVersionSelection } from "./use-version-selection";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";
import { SettingsSaveEditorProvider } from "@/providers/settings-save-editor-provider";
import { useProviderPackVersionManagerSupport } from "./provider-pack-version-manager-capability";
import {
  createVersionManagerPanelToken,
  registerVersionManagerPanel,
  versionManagerPanelIsMounted,
  type VersionManagerPanelToken,
} from "./provider-pack-version-manager-presence";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useProvidersInstallPackVersionForClient } from "@/hooks/providers/use-providers-install-pack-version-mutation";
import { useProvidersRefreshPackDiscoveryForClient } from "@/hooks/providers/use-providers-refresh-pack-discovery-mutation";
import { useProvidersRemovePackVersionForClient } from "@/hooks/providers/use-providers-remove-pack-version-mutation";
import { useProvidersSetPackPolicyForClient } from "@/hooks/providers/use-providers-set-pack-policy-mutation";
import { useProvidersUsePackVersionForClient } from "@/hooks/providers/use-providers-use-pack-version-mutation";
import type { HostRpcRegistry } from "@/lib/host";
import { cn } from "@/lib/utils";
import {
  comparePackVersionsDescending,
  formatSharedWithProvidersLine,
  installPackVersionRefusalMessage,
  isBlockingCertification,
  packDiscoveryCheckOutcomeNotice,
  refreshPackDiscoveryRefusalMessage,
  removeResultUserMessage,
  updateBannerDownloadEligibility,
  packVersionUseRefusalMessage,
  versionDeleteEligibility,
  versionDownloadEligibility,
  versionInstallFetchLabel,
  versionRowChip,
  versionShowsDeleteAction,
  versionShowsInstallFetchAction,
  versionTroubleLine,
  environmentPinUseEligibility,
  versionUseEligibility,
  type PackDiscoveryCheckNotice,
  type VersionDeleteEligibility,
  type VersionDownloadEligibility,
  type VersionRowChip,
  type VersionUseEligibility,
} from "./provider-pack-version-manager-model";

/** Pending key for the Latest row (version: null). */
const CLEAR_PIN_PENDING_KEY = "__auto__";

/**
 * Public props for the per-pack version manager. The CLI candidates table
 * ticket mounts this panel and supplies the wire fields from `providers.list`
 * v7.0 (`packId` + `managedVersions`) plus the **settings-scoped** `hostId`
 * already threaded through this tree (`scope.hostId`). Do not ambiently
 * re-read the globally active host — the settings surface can display one
 * host while another is active.
 *
 * Capability: gated on every member of
 * {@link PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS} via
 * {@link useProviderPackVersionManagerSupport} (three-valued) against the
 * **passed** `hostId`.
 * - `hostId === null` or support `null` → pending (not unsupported).
 * - support `false` → clear "host too old" (no action buttons).
 * - support `true` → full panel.
 */
export type ProviderPackVersionManagerPanelProps = {
  /** Radix keeps the panel mounted during the popover's exit animation. */
  readonly closing?: boolean;
  /**
   * Settings-scoped host this panel is about. Same source as every other
   * child under `providers-settings-panel` (`scope.hostId`). Null when the
   * scope has no host yet — treated like capability-unknown (pending), never
   * as "unsupported".
   */
  readonly hostId: string | null;
  /** Machine-shared pack id (e.g. `opencode`). Keys every mutation. */
  readonly packId: string;
  /**
   * Short pack title for the header, e.g. `"opencode CLI"`. Not a provider
   * id — shared packs have one name that is not any single provider.
   */
  readonly packDisplayName: string;
  /** Per-pack manager state from the provider row. */
  readonly managedVersions: ProviderManagedVersions;
  readonly refusedVersions: readonly ProviderMacosRequirement["refusedVersions"][number][];
  readonly runningMacos: string | null;
  /**
   * Explicit host client for `hostId` (or `null` when unavailable). Every call
   * site decides which host owns pack reads and discovery checks instead of
   * silently falling back to an ambient host.
   */
  readonly client: HostClient<HostRpcRegistry> | null;
  /**
   * Set on an environment page, null on a computer's own CLI page. The menu
   * is then the environment's control: it marks this pin as selected, writes
   * it through `onSelectVersion`, and still allows on-demand update checks
   * (`Check for updates`) via the online reporting host while keeping
   * host-local Download / Delete / auto-download mutations off.
   */
  readonly environmentPin: EnvironmentPackPinSelection | null;
};

export type EnvironmentPackAction = "updates" | "clear" | `pin:${string}`;

/** The environment item's pin, written by the page that owns that item. */
export type EnvironmentPackPinSelection = {
  readonly pinnedVersion: string | null;
  readonly onSelectVersion: (pinnedVersion: string | null) => void;
  readonly pending: EnvironmentPackAction | null;
};

type ScopedPinNotice = {
  readonly panel: VersionManagerPanelToken;
  readonly notice: BannerNotice;
};

function pinNoticeWithin(
  value: ScopedPinNotice | null,
  panel: VersionManagerPanelToken,
): BannerNotice | null {
  return value?.panel === panel ? value.notice : null;
}

type RowNotice = {
  readonly panel: VersionManagerPanelToken;
  readonly version: string;
  readonly message: string;
} & (
  | { readonly kind: "info"; readonly copy: ProviderPackVersion }
  | { readonly kind: "error" }
);

/** Banner-scoped notice when the durable update version has no row to attach. */
type BannerNotice = {
  readonly kind: "error";
  readonly message: string;
};

/**
 * The row whose Delete is armed — identified by WHERE it is, not just which
 * version, so the arming cannot outlive the host and pack it was made on.
 */
type ArmedDelete = {
  readonly hostId: string | null;
  readonly packId: string;
  readonly version: string;
};

/** The armed version, but only while the panel still shows the host and pack it was armed on. */
function armedVersionWithin(
  armed: ArmedDelete | null,
  hostId: string | null,
  packId: string,
): string | null {
  if (armed === null) return null;
  if (armed.hostId !== hostId || armed.packId !== packId) return null;
  return armed.version;
}

/**
 * WHERE a check was dispatched from — same shape and same reason as
 * {@link ArmedDelete}.
 *
 * An update check is the longest-lived request on this surface by a wide
 * margin: it can join the host's in-flight discovery tick, so one press is
 * budgeted `PROVIDER_PACK_DISCOVERY_CHECK_TIMEOUT_MS` — minutes, not seconds.
 * Over that window the panel it was pressed in can stop being the panel it
 * comes back to, in two independent ways, because it is mounted UNKEYED under
 * a settings scope: the scope's host can AUTO-FOLLOW to another machine, and
 * the popover can be re-pointed at another pack. Neither remounts this
 * component, so neither resets a bare notice.
 *
 * Without the identity, host X's "Couldn't reach the registry" lands in host
 * Y's footer, and pack A's still-running check keeps pack B's button disabled.
 * Both read as a statement about what the user is looking at now.
 */
type CheckIdentity = {
  readonly hostId: string | null;
  readonly packId: string;
};

/** Whether an identity captured at dispatch is still the one on screen. */
function checkIdentityMatches(
  identity: CheckIdentity | null,
  hostId: string | null,
  packId: string,
): boolean {
  if (identity === null) return false;
  return identity.hostId === hostId && identity.packId === packId;
}

/**
 * Whether the check still running is the one THIS host and pack dispatched.
 *
 * A module-level predicate rather than an inline `&&` for the same reason
 * `armedVersionWithin` is one: the panel body is at its complexity ceiling, and
 * this is a fact about an identity, not about rendering.
 */
function checkIsPendingWithin(
  identity: CheckIdentity | null,
  isPending: boolean,
  hostId: string | null,
  packId: string,
): boolean {
  if (!isPending) return false;
  return checkIdentityMatches(identity, hostId, packId);
}

/** The check notice, but only while the panel still shows the host and pack it answers about. */
function checkNoticeWithin(
  scoped: ScopedCheckNotice | null,
  hostId: string | null,
  packId: string,
): PackDiscoveryCheckNotice | null {
  if (scoped === null) return null;
  if (!checkIdentityMatches(scoped.identity, hostId, packId)) return null;
  return scoped.notice;
}

/** A check outcome plus the identity it is an answer about. */
type ScopedCheckNotice = {
  readonly identity: CheckIdentity;
  readonly notice: PackDiscoveryCheckNotice;
};

/**
 * Per-pack version manager panel (B5-T2).
 *
 * Three regions, in the order a reader needs them: what is true of the pack
 * right now (sharing, a pin, an available update), the versions themselves,
 * and one persistent setting pinned to the bottom.
 *
 * The panel used to open with a titled header bar — `<pack> CLI · versions`,
 * a footprint line, and the auto-download switch. All three were dropped:
 *
 * - The TITLE restated the row the popover is anchored to. It is opened from
 *   one specific CLI's version cell, so naming that CLI again is the widest,
 *   loudest element on the surface saying the one thing the user cannot have
 *   forgotten. `aria-label` on the section keeps it for screen readers, which
 *   do NOT get the anchoring for free.
 * - The FOOTPRINT was `managedVersions.totalSizeBytes` — the whole pack cell
 *   across every retained version — sitting directly above rows whose own
 *   sizes are per-version. Two numbers on different axes, one labelled "on
 *   disk" and neither summing to the other, read as an error in the smaller
 *   one. The per-version sizes stayed (they answer "what will this cost me");
 *   the total left, because a pack-wide figure belongs wherever pack-wide
 *   storage is managed, not in a version picker.
 * - The SWITCH moved to the footer. It is a durable preference, not an action
 *   on any version, so it wants the calmest position on the surface rather
 *   than the most prominent — and out of the header it stops competing with
 *   the pin banner for the same corner.
 *
 * Mutations go through the v7.0 pack RPCs; the footer's update check is a read
 * on a separate optional method, gated separately.
 *
 * Capability-gated (non-floor optional RPCs): see
 * {@link PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS}.
 */
export function ProviderPackVersionManagerPanel(
  props: ProviderPackVersionManagerPanelProps,
): JSX.Element {
  // Share one save-editor session across `useProvidersUsePackVersion` and
  // `useProvidersSetPackPolicy` so pinning a version and toggling auto-download
  // in the same open popover advance the same `pack_policy` revision.
  return (
    <SettingsSaveEditorProvider>
      {props.packId === "qwen" && props.environmentPin === null ? (
        <QwenVersionManager {...props} />
      ) : (
        <ProviderPackVersionManagerPanelInner
          {...props}
          retainsVersions={
            props.packId === "claude" || props.packId === "codex"
          }
        />
      )}
    </SettingsSaveEditorProvider>
  );
}

function QwenVersionManager(
  props: ProviderPackVersionManagerPanelProps,
): JSX.Element {
  const target = useHostOptions().hosts.find(
    (host) => host.hostId === props.hostId,
  );
  return (
    <ProviderPackVersionManagerPanelInner
      {...props}
      retainsVersions={hostOsOfPlatform(target?.platform ?? null) === "windows"}
    />
  );
}

function ProviderPackVersionManagerPanelInner(
  props: ProviderPackVersionManagerPanelProps & {
    readonly retainsVersions: boolean;
  },
): JSX.Element {
  const { hostId, packId, packDisplayName, managedVersions } = props;
  const canEdit = useCanEditConfiguration();
  // Gate against the settings-scoped host only. The hook already returns null
  // when hostId is null (no handshake possible yet).
  const methodSupport = useProviderPackVersionManagerSupport(hostId);
  // Read unconditionally, beside the gate above, so hook order is fixed. The
  // BOOLEAN form is right because this control merely hides: an unanswered
  // handshake reads as absent, the button appears once the manifest arrives,
  // and nothing is stranded meanwhile. Gated here rather than through
  // {@link PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS} so it can hide
  // alone - see that array's doc for why it is not a member.
  const canCheckForUpdates = useHostSupportsMethod(
    hostId,
    "providers.refreshPackDiscovery",
  );

  // This panel's own identity, handed to every mutation it starts so the
  // outcome comes back to THIS panel rather than to whichever panel happens to
  // be mounted when the response lands. Re-minted when the pack changes: an
  // RPC still in flight for the old pack then holds a token this panel no
  // longer registers, and the hook toasts it instead of trusting a panel that
  // has no row for it. The same applies when Settings follows another host. A recomputation for any other reason degrades the same
  // way - toward a toast, never toward silence.
  const panelToken = useMemo(
    () => ({ ...createVersionManagerPanelToken(packId), hostId }),
    [hostId, packId],
  );

  const hostClient = props.client;
  const install = useProvidersInstallPackVersionForClient(
    hostClient,
    panelToken,
  );
  const remove = useProvidersRemovePackVersionForClient(hostClient, panelToken);
  const useVersion = useProvidersUsePackVersionForClient(
    hostClient,
    panelToken,
  );
  const setPolicy = useProvidersSetPackPolicyForClient(hostClient);
  const check = useProvidersRefreshPackDiscoveryForClient(
    hostClient,
    panelToken,
  );

  const { notices, setNotices, setRowNotice, recordRemoval } =
    useVersionNotices(panelToken, managedVersions);
  const [bannerNotice, setBannerNotice] = useState<BannerNotice | null>(null);
  // A refused return to Latest, drawn on the Latest row. Not `bannerNotice`:
  // `UpdateAvailableBanner` mounts only while an update is pending.
  const [pinNotice, setPinNotice] = useState<ScopedPinNotice | null>(null);
  // Footer-scoped, and the only notice on this surface that can be GOOD news:
  // a check answers neutrally as often as not, so unlike the row and banner
  // notices it carries a tone rather than being error-only.
  //
  // Carries the host and pack it is an answer ABOUT, and is read through
  // `checkNoticeWithin` — the same derived-identity-match shape `armedDelete`
  // uses, for the same auto-follow reason, and here also for a pack change.
  const [checkNotice, setCheckNotice] = useState<ScopedCheckNotice | null>(
    null,
  );
  // The identity the in-flight check was dispatched FOR, so `check.isPending`
  // — which belongs to the mutation, not to any one pack — only ever disables
  // the button that started it.
  const [checkInFlight, setCheckInFlight] = useState<CheckIdentity | null>(
    null,
  );
  const [pendingVersion, setPendingVersion] = useState<string | null>(null);
  // The version whose Delete is ARMED — its icon has been clicked once and is
  // now showing a labelled "Delete?" awaiting the second click.
  //
  // Delete used to be a word-labelled button that fired on its only click. It
  // is now a 28px unlabelled trash icon sitting one gap away from the other
  // row actions, which makes a mis-click both likelier and less obviously a
  // mistake while it is happening. Re-downloading is usually the whole cost of
  // one, but not always: an `uncertified` version is still installed, still
  // usable, and NOT re-downloadable, so for that row a slip is irreversible.
  //
  // Deliberately not a timeout — a self-disarming control is untestable
  // without fake timers and, worse, can disarm between a user deciding and
  // clicking. It disarms on any other action in the panel (via `clearNotice`)
  // and on unmount, which closing the popover does.
  //
  // Keyed by host and pack as well as version, because this panel is mounted
  // unkeyed under a settings scope whose host can AUTO-FOLLOW to another
  // machine while the popover is open. A bare version string would survive
  // that move, and if the new host also carries `1.5.0` its row would mount
  // already armed — one press from deleting something on a machine the user
  // never armed anything on. Matching the full key makes the move disarm for
  // free, with no effect and no remount.
  const [armedDelete, setArmedDelete] = useState<ArmedDelete | null>(null);
  const armedVersion = armedVersionWithin(armedDelete, hostId, packId);

  // Tell the mutation hooks this panel is on screen to render outcomes. While
  // it is, refusals draw inline below, anchored to what they are about; once
  // the popover closes this unregisters and the hooks toast instead. Without
  // it, an outcome that lands after close is either dropped or double-drawn.
  //
  // Registered only for the render that actually HAS those inline surfaces.
  // The pending and unsupported branches below return early, before any notice
  // is drawn, so a registration there would claim an outcome it cannot show.
  const canRenderOutcome =
    !props.closing && hostId !== null && methodSupport === true;
  useLayoutEffect(() => {
    if (!canRenderOutcome) return undefined;
    return registerVersionManagerPanel(panelToken);
  }, [canRenderOutcome, panelToken]);

  const selection = useVersionSelection(
    props,
    panelToken,
    canRenderOutcome && canEdit,
    async (request) => {
      const response = await remove.mutateAsync(request);
      recordRemoval(request.version, response);
    },
  );

  const sharedLine = formatSharedWithProvidersLine(
    managedVersions.sharedWithProviders,
  );
  const updateAvailable = updateAvailableHere(managedVersions);
  const bannerDownload =
    updateAvailable === null
      ? null
      : downloadEligibilityWithMacosRefusal(
          updateBannerDownloadEligibility(
            managedVersions.available,
            updateAvailable.version,
          ),
          macosVersionRefusalMessage(
            props.refusedVersions,
            props.runningMacos,
            updateAvailable.version,
          ),
        );

  // Runs at the top of every action. Disarming the delete here is what keeps
  // an armed row from surviving the user's attention moving elsewhere.
  const clearNotice = useCallback(() => {
    setNotices(new Map());
    setBannerNotice(null);
    setPinNotice(null);
    setCheckNotice(null);
    setArmedDelete(null);
  }, [setNotices]);

  const onToggleAutoDownload = useCallback(
    (next: boolean) => {
      if (!canEdit) return;
      clearNotice();
      setPolicy.mutate({
        packId,
        autoDownload: next,
        policy: {
          pinnedVersion: managedVersions.pinnedVersion,
          autoDownload: next,
        },
      });
    },
    [canEdit, clearNotice, managedVersions.pinnedVersion, packId, setPolicy],
  );

  // No `pendingVersion`: a check is about the PACK, and `check.isPending` is
  // the whole of its pending state. Both arms land here rather than only the
  // refusal, because an outcome is the only thing this action produces - a
  // successful check with nothing to say would otherwise look like a button
  // that did nothing.
  const onCheckForUpdates = useCallback(() => {
    if (!canEdit) return;
    clearNotice();
    // Captured at DISPATCH, not read at delivery: by the time this answers,
    // `hostId` and `packId` may name a different panel (see `CheckIdentity`).
    // Stamping the result means a stale one is filtered on render instead of
    // overwriting an identity it says nothing about.
    const identity: CheckIdentity = { hostId, packId };
    setCheckInFlight(identity);
    check.mutate(
      { packId },
      {
        // Clears the slot only while it still holds THIS dispatch, so a
        // callback that no longer owns it cannot re-enable a button whose
        // check is still running.
        //
        // Unreachable today, and deliberately not left resting on that:
        // `MutationObserver.mutate` overwrites its single `#mutateOptions`
        // and `removeObserver`s the superseded mutation, and `#notify` is
        // only ever reached from that observer list - so a second press
        // silently drops the first press's callbacks rather than racing
        // them. That is a fact about @tanstack/query-core, not about this
        // panel, and this slot is the panel's. One line up, `onSuccess`
        // already declines to rest on it for the same reason.
        //
        // REFERENCE equality, not `checkIdentityMatches`: two dispatches for
        // the same host and pack are value-equal but are not the same
        // request, so a value comparison would let a re-pointed-away-and-back
        // A's settle clear the slot the SECOND A owns - the bug this guards.
        onSettled: () =>
          setCheckInFlight((current) =>
            current === identity ? null : current,
          ),
        onSuccess: (response) => {
          setCheckNotice({
            identity,
            notice: response.result.ok
              ? packDiscoveryCheckOutcomeNotice(response.result.outcome)
              : {
                  kind: "error",
                  message: refreshPackDiscoveryRefusalMessage(
                    response.result.code,
                  ),
                },
          });
        },
      },
    );
  }, [canEdit, check, clearNotice, hostId, packId]);

  const onDownload = useCallback(
    (version: string) => {
      if (!canEdit) return;
      clearNotice();
      setPendingVersion(version);
      const hasRow = managedVersions.available.some(
        (entry) => entry.version === version,
      );
      install.mutate(
        { packId, version },
        {
          onSettled: () => setPendingVersion(null),
          onSuccess: (response) => {
            if (!response.result.ok) {
              const message = installPackVersionRefusalMessage(
                response.result.code,
              );
              if (hasRow) {
                setRowNotice({
                  panel: panelToken,
                  version,
                  kind: "error",
                  message,
                });
              } else {
                // Durable banner may name a version with no row — surface on
                // the banner, not a phantom row notice.
                setBannerNotice({ kind: "error", message });
              }
            }
          },
        },
      );
    },
    [
      canEdit,
      setRowNotice,
      clearNotice,
      install,
      managedVersions.available,
      packId,
      panelToken,
    ],
  );

  const onUse = useCallback(
    (version: string) => {
      if (!canEdit) return;
      clearNotice();
      if (props.environmentPin !== null) {
        props.environmentPin.onSelectVersion(version);
        return;
      }
      setPendingVersion(version);
      useVersion.mutate(
        {
          packId,
          version,
          policy: {
            pinnedVersion: version,
            autoDownload: managedVersions.autoDownload,
          },
        },
        {
          onSettled: () => setPendingVersion(null),
          // Refusal only. The success confirmation is owned by the hook, so it
          // still reaches the user when this popover closes mid-flight.
          onSuccess: (response) => {
            if (response.result.ok || !versionManagerPanelIsMounted(panelToken))
              return;
            setRowNotice({
              panel: panelToken,
              version,
              kind: "error",
              message: packVersionUseRefusalMessage(response.result),
            });
          },
        },
      );
    },
    [
      canEdit,
      setRowNotice,
      clearNotice,
      managedVersions.autoDownload,
      packId,
      panelToken,
      props.environmentPin,
      useVersion,
    ],
  );

  const onClearPin = useCallback(() => {
    if (!canEdit) return;
    clearNotice();
    if (props.environmentPin !== null) {
      props.environmentPin.onSelectVersion(null);
      return;
    }
    setPendingVersion(CLEAR_PIN_PENDING_KEY);
    useVersion.mutate(
      {
        packId,
        version: null,
        policy: {
          pinnedVersion: null,
          autoDownload: managedVersions.autoDownload,
        },
      },
      {
        onSettled: () => setPendingVersion(null),
        // Refusal only; the hook owns the success confirmation.
        onSuccess: (response) => {
          if (response.result.ok || !versionManagerPanelIsMounted(panelToken))
            return;
          // Shown on the Latest row, which is always there: the chosen version
          // has no row once the channel stops listing it, and the update banner
          // mounts only when an update is pending.
          setPinNotice({
            panel: panelToken,
            notice: {
              kind: "error",
              message: packVersionUseRefusalMessage(response.result),
            },
          });
        },
      },
    );
  }, [
    canEdit,
    clearNotice,
    managedVersions.autoDownload,
    packId,
    panelToken,
    props.environmentPin,
    useVersion,
  ]);

  // First click on the trash: arm this row and clear whatever else was showing.
  // `clearNotice` disarms, so the set has to follow it rather than precede it.
  const onArmDelete = useCallback(
    (version: string) => {
      if (!canEdit) return;
      clearNotice();
      setArmedDelete({ hostId, packId, version });
    },
    [canEdit, clearNotice, hostId, packId],
  );

  const onDelete = useCallback(
    (version: string) => {
      if (!canEdit) return;
      clearNotice();
      setPendingVersion(version);
      remove.mutate(
        { packId, version },
        {
          onSettled: () => setPendingVersion(null),
          onSuccess: (response) => recordRemoval(version, response),
        },
      );
    },
    [canEdit, clearNotice, packId, recordRemoval, remove],
  );

  const unavailable = versionManagerAvailabilityView(
    hostId,
    methodSupport,
    packId,
    packDisplayName,
  );
  if (unavailable !== null) return unavailable;

  const environmentPin = props.environmentPin;
  const chosen = chosenVersion(managedVersions, environmentPin);
  const rows = [...managedVersions.available].sort((a, b) =>
    comparePackVersionsDescending(a.version, b.version),
  );

  // `check.isPending` is deliberately NOT a member. Every other action here
  // mutates the pack, so one in flight is a reason to hold the rest; a check
  // only reads a head, and it can hold the join window for minutes because the
  // host answers it from the whole enabled set's poll. Locking Download / Use /
  // Delete and the auto-download switch for that long - over a read - is the
  // wrong trade. The check's own button still disables on `anyPending`, so the
  // exclusion is one-way.
  const anyPending =
    [install, remove, useVersion, setPolicy, selection].some(
      (write) => write.isPending,
    ) ||
    (environmentPin !== null && environmentPin.pending !== null);
  const actionsDisabled = !canEdit || anyPending;

  // Both scoped to the identity that DISPATCHED the check, so a request still
  // in flight for another host or pack neither speaks for this one nor holds
  // its button down.
  const visibleCheckNotice = checkNoticeWithin(checkNotice, hostId, packId);
  const checkPendingHere = checkIsPendingWithin(
    checkInFlight,
    check.isPending,
    hostId,
    packId,
  );

  const updateBanner = resolveUpdateBannerProps({
    updateAvailable,
    available: managedVersions.available,
    environmentPin,
    bannerDownload,
    refusedVersions: props.refusedVersions,
    runningMacos: props.runningMacos,
    bannerNotice,
    pendingVersion,
    installPending: install.isPending,
    actionsDisabled,
    onUse,
    onDownload,
  });

  return (
    <section
      data-testid="provider-pack-version-manager"
      data-pack-id={packId}
      data-host-id={hostId}
      // `min-h-0` so the list below can actually scroll inside a height-capped
      // container instead of forcing this section past it.
      //
      // NO frame of its own. This panel only ever mounts inside
      // `VersionMenuTrigger`'s `PopoverContent`, which already draws the
      // surface: `rounded-lg bg-popover ring-1 shadow-md`, with `p-0` and
      // `overflow-hidden` so a full-bleed child clips to its corners. The
      // `rounded-xl border border-border bg-card` this used to add put a
      // SECOND 1px line inside the ring at a LARGER radius than the container
      // it sat in, so the popover's own corners showed through as four slivers
      // behind the card's — the frayed edge in the report. `bg-card` over
      // `bg-popover` was a second, quieter mismatch of the same kind.
      className={cn("flex w-full min-h-0 flex-col overflow-hidden", {
        "overflow-y-auto": selection.offered,
      })}
      aria-label={`${packDisplayName} versions`}
    >
      {sharedLine === null ? null : <SharedPackLine line={sharedLine} />}

      {updateBanner !== null ? (
        <UpdateAvailableBanner {...updateBanner} />
      ) : null}

      <SelectVersionsButton
        offered={selection.offered}
        selecting={selection.selecting}
        disabled={actionsDisabled}
        onToggle={() => {
          clearNotice();
          selection.toggle();
        }}
      />

      {/*
        Capped so the list SHOWS about four rows and scrolls the rest, instead
        of growing to whatever the popover's own `max-h` allows. Two reasons
        the outer cap was not enough: `managedVersions.available` is every
        published version plus every retained install, so on a mature pack the
        popover simply became a full-height wall of near-identical rows; and
        the footer only reads as a footer when the list visibly ends above it.
        Viewport-derived, per the repo's fluid-sizing rule. A row is ~41px
        (`py-1.5` around a 28px icon button, plus its 1px rule), so 10.5rem
        lands PART-WAY THROUGH the fifth: four rows read whole and the clipped
        one is the scroll affordance. A cap on a row boundary would look like
        the list simply ends. With selection controls, let the panel itself
        scroll on short screens so the two action bands cannot crush the list.
      */}
      <ul
        className={cn(
          "flex max-h-[min(45vh,10.5rem)] w-full min-h-0 flex-col overflow-y-auto",
          { "shrink-0": selection.offered },
        )}
      >
        <LatestVersionRow
          selected={chosen === null}
          notice={pinNoticeWithin(pinNotice, panelToken)}
          pending={isClearPinPending(
            environmentPin,
            pendingVersion,
            useVersion.isPending,
          )}
          actionsDisabled={actionsDisabled}
          onUse={onClearPin}
        />
        {chosen !== null && !rows.some((row) => row.version === chosen) ? (
          <UnlistedChosenRow version={chosen} />
        ) : null}
        {rows.map((row) => (
          <VersionRow
            key={row.version}
            row={row}
            macosRefusal={macosVersionRefusalMessage(
              props.refusedVersions,
              props.runningMacos,
              row.version,
            )}
            notice={notices.get(row.version) ?? null}
            selection={
              selection.selectable(row) ? (
                <Checkbox
                  aria-label={`Select ${row.version}`}
                  checked={selection.checkedVersions.has(row.version)}
                  disabled={actionsDisabled}
                  onCheckedChange={(tick) => {
                    setArmedDelete(null);
                    selection.change(row, tick === true);
                  }}
                />
              ) : null
            }
            chosenVersion={chosen}
            environmentPin={environmentPin}
            deleteArmed={armedVersion === row.version}
            downloadPending={
              pendingVersion === row.version && install.isPending
            }
            usePending={isRowUsePending(
              environmentPin,
              pendingVersion,
              useVersion.isPending,
              row.version,
            )}
            deletePending={pendingVersion === row.version && remove.isPending}
            actionsDisabled={actionsDisabled}
            onDownload={onDownload}
            onUse={onUse}
            onArmDelete={onArmDelete}
            onDelete={onDelete}
          />
        ))}
        {rows.length === 0 ? (
          <li className="border-t border-border px-4 py-6 text-center text-ui-sm text-muted-foreground">
            No versions listed for this pack yet.
          </li>
        ) : null}
      </ul>

      {selection.confirmationCount !== null ? (
        <DeleteVersionsButton
          client={hostClient}
          packId={packId}
          count={selection.confirmationCount}
          pending={selection.isPending}
          disabled={actionsDisabled}
          onConfirm={(readPack) => {
            clearNotice();
            void selection.confirm(readPack, (version) => {
              setRowNotice({
                panel: panelToken,
                version,
                kind: "error",
                message: "Couldn't delete this version.",
              });
            });
          }}
        />
      ) : null}

      <div className="sr-only" role="log" aria-live="polite">
        {Array.from(notices.values(), (notice) => (
          <div
            key={notice.version}
          >{`${notice.version} ${notice.message}`}</div>
        ))}
      </div>
      <VersionManagerFooter
        autoDownload={managedVersions.autoDownload}
        policyPending={setPolicy.isPending}
        actionsDisabled={actionsDisabled}
        canCheckForUpdates={canCheckForUpdates}
        checkPending={checkPendingHere}
        checkNotice={visibleCheckNotice}
        onEnvironmentPage={environmentPin !== null}
        onToggleAutoDownload={onToggleAutoDownload}
        onCheckForUpdates={onCheckForUpdates}
      />
    </section>
  );
}

function useVersionNotices(
  panel: VersionManagerPanelToken,
  versions: ProviderManagedVersions,
) {
  const [notices, setNotices] = useState<ReadonlyMap<string, RowNotice>>(
    new Map(),
  );
  const setRowNotice = useCallback((notice: RowNotice) => {
    setNotices((previous) => new Map(previous).set(notice.version, notice));
  }, []);
  const copies = useMemo(
    () => new Map(versions.available.map((row) => [row.version, row])),
    [versions.available],
  );
  // Drop superseded outcomes permanently, even if the same version returns.
  const valid = new Map(notices);
  for (const [version, notice] of notices) {
    if (
      notice.panel !== panel ||
      (notice.kind === "info" &&
        (versions.pinnedVersion === version ||
          !sameVersionCopy(notice.copy, copies.get(version))))
    ) {
      valid.delete(version);
    }
  }
  if (valid.size !== notices.size) setNotices(valid);

  const recordRemoval = useCallback(
    (version: string, response: ProvidersRemovePackVersionResponse) => {
      if (response.result.ok) return;
      const message = removeResultUserMessage(response.result);
      if (response.result.code === "deferred-locked") {
        const copy = copies.get(version);
        if (copy) setRowNotice({ panel, version, kind: "info", message, copy });
      } else {
        setRowNotice({ panel, version, kind: "error", message });
      }
    },
    [panel, copies, setRowNotice],
  );
  return { notices, setNotices, setRowNotice, recordRemoval };
}

function SelectVersionsButton(props: {
  readonly offered: boolean;
  readonly selecting: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
}): JSX.Element | null {
  if (!props.offered) return null;
  return (
    <div className="flex shrink-0 justify-end px-4 py-1.5">
      <Button
        type="button"
        size="xs"
        variant="outline"
        aria-pressed={props.selecting}
        disabled={props.disabled}
        onClick={props.onToggle}
      >
        Select versions
      </Button>
    </div>
  );
}

function DeleteVersionsButton(props: {
  readonly client: ProviderPackVersionManagerPanelProps["client"];
  readonly packId: string;
  readonly count: string;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onConfirm: (
    readPack: () => Promise<ProviderCliState | undefined>,
  ) => void;
}): JSX.Element {
  const list = useProvidersListForClient(props.client, {
    enabled: false,
    subscribed: false,
  });
  const cache = useQueryClient().getQueryCache();
  const readPack = async () => {
    // A cancelled refetch can resolve to the old successful observer result.
    // Only the new request's own promise carries the answer or cancellation.
    const pending = () =>
      cache.get<ProvidersListResponse>(list.entryHash)?.promise;
    const before = pending();
    const settled = list.refetch();
    const request = pending();
    if (!request || request === before) return undefined;
    const [answer, result] = await Promise.all([request, settled]);
    if (pending() !== request || !result.isSuccess) return undefined;
    return answer.providers.find(
      (provider) => provider.packId === props.packId,
    );
  };
  const confirm = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = confirm.current;
    return () => {
      if (!button || document.activeElement !== button) return;
      const menu = button.closest("section");
      // The other controls become enabled in the same commit that removes us.
      queueMicrotask(() => {
        if (!menu?.isConnected || menu.closest('[data-state="closed"]')) return;
        const target =
          menu.querySelector<HTMLButtonElement>(
            "button[aria-pressed]:enabled",
          ) ??
          menu.querySelector<HTMLButtonElement>(
            'button:enabled:not([aria-disabled="true"])',
          );
        target?.focus();
      });
    };
  }, []);
  return (
    <div className="sticky bottom-0 flex shrink-0 justify-end border-t border-border bg-popover px-4 py-1.5">
      <Button
        ref={confirm}
        type="button"
        size="xs"
        variant="destructive"
        aria-disabled={props.disabled || undefined}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (!props.disabled) props.onConfirm(readPack);
        }}
      >
        Delete {props.count} versions?
        {props.pending ? <MutedAgentSpinner /> : null}
      </Button>
    </div>
  );
}

function isClearPinPending(
  environmentPin: EnvironmentPackPinSelection | null,
  pendingVersion: string | null,
  useVersionPending: boolean,
): boolean {
  if (environmentPin !== null) return environmentPin.pending === "clear";
  return pendingVersion === CLEAR_PIN_PENDING_KEY && useVersionPending;
}

function isRowUsePending(
  environmentPin: EnvironmentPackPinSelection | null,
  pendingVersion: string | null,
  useVersionPending: boolean,
  version: string,
): boolean {
  if (environmentPin !== null)
    return environmentPin.pending === `pin:${version}`;
  return pendingVersion === version && useVersionPending;
}

function resolveUpdateBannerProps(input: {
  readonly updateAvailable: { readonly version: string } | null;
  readonly available: readonly ProviderPackVersion[];
  readonly environmentPin: EnvironmentPackPinSelection | null;
  readonly bannerDownload: VersionDownloadEligibility | null;
  readonly refusedVersions: readonly ProviderMacosRequirement["refusedVersions"][number][];
  readonly runningMacos: string | null;
  readonly bannerNotice: BannerNotice | null;
  readonly pendingVersion: string | null;
  readonly installPending: boolean;
  readonly actionsDisabled: boolean;
  readonly onUse: (version: string) => void;
  readonly onDownload: (version: string) => void;
}): {
  readonly version: string;
  readonly actionLabel: "Use" | "Download";
  readonly canAction: boolean;
  readonly disabledReason: string | null;
  readonly notice: BannerNotice | null;
  readonly actionPending: boolean;
  readonly actionsDisabled: boolean;
  readonly onAction: (version: string) => void;
} | null {
  const { updateAvailable, environmentPin, bannerDownload } = input;
  if (updateAvailable === null) return null;
  if (environmentPin !== null) {
    const row = input.available.find(
      (entry) => entry.version === updateAvailable.version,
    );
    if (row === undefined) {
      return {
        version: updateAvailable.version,
        actionLabel: "Use",
        canAction: false,
        disabledReason:
          "Can't confirm this version is fetchable — reconnect to check updates",
        notice: input.bannerNotice,
        actionPending: false,
        actionsDisabled: input.actionsDisabled,
        onAction: input.onUse,
      };
    }
    const refusal = macosVersionRefusalMessage(
      input.refusedVersions,
      input.runningMacos,
      updateAvailable.version,
    );
    const elig = rowUseEligibility(row, refusal, environmentPin);
    const alreadyPinned =
      environmentPin.pinnedVersion === updateAvailable.version;
    return {
      version: updateAvailable.version,
      actionLabel: "Use",
      canAction: elig.allowed,
      disabledReason: elig.allowed || alreadyPinned ? null : elig.reason,
      notice: input.bannerNotice,
      actionPending:
        environmentPin.pending === `pin:${updateAvailable.version}`,
      actionsDisabled: input.actionsDisabled,
      onAction: input.onUse,
    };
  }
  if (bannerDownload === null) return null;
  return {
    version: updateAvailable.version,
    actionLabel: "Download",
    canAction: bannerDownload.allowed,
    disabledReason: bannerDownload.allowed ? null : bannerDownload.reason,
    notice: input.bannerNotice,
    actionPending:
      input.pendingVersion === updateAvailable.version && input.installPending,
    actionsDisabled: input.actionsDisabled,
    onAction: input.onDownload,
  };
}

function versionManagerAvailabilityView(
  hostId: string | null,
  methodSupport: boolean | null,
  packId: string,
  packDisplayName: string,
): JSX.Element | null {
  // hostId null OR support null: absence of knowledge, not evidence of absence.
  if (hostId === null || methodSupport === null) {
    return (
      <div
        data-testid="provider-pack-version-manager-pending"
        data-pack-id={packId}
        className="flex w-full items-center gap-2 px-4 py-3 text-ui-sm text-muted-foreground"
        aria-busy="true"
        aria-label={`${packDisplayName} versions loading`}
      >
        <MutedAgentSpinner />
        <span>Checking host support for version management…</span>
      </div>
    );
  }
  if (!methodSupport) {
    return (
      <div
        data-testid="provider-pack-version-manager-unsupported"
        data-pack-id={packId}
        className="w-full px-4 py-3 text-ui-sm text-muted-foreground"
        role="status"
      >
        Managing managed CLI versions requires a newer Traycer host. The
        provider table still works; update this host to download, switch, or
        delete individual versions.
      </div>
    );
  }
  return null;
}

/**
 * The only warning that a pack backs several providers, which is what makes a
 * delete here reach further than the CLI the user opened this from.
 */
function SharedPackLine(props: { readonly line: string }): JSX.Element {
  return (
    <p
      data-testid="provider-pack-shared-line"
      className="w-full shrink-0 border-b border-border bg-foreground/5 px-4 py-2.5 text-ui-xs text-muted-foreground"
    >
      {props.line}
    </p>
  );
}

/**
 * Following new versions, as the first choice in the list. Choosing a version
 * below stays on it, and this row is the way back.
 */
function LatestVersionRow(props: {
  readonly selected: boolean;
  readonly notice: BannerNotice | null;
  readonly pending: boolean;
  readonly actionsDisabled: boolean;
  readonly onUse: () => void;
}): JSX.Element {
  return (
    <li data-testid="provider-pack-latest-row" className="w-full px-4 py-1.5">
      <div className="flex min-h-7 w-full items-center gap-2">
        <span className="text-ui-sm text-foreground">Latest</span>
        {props.selected ? <SelectedChip /> : null}
        <span className="flex-1" />
        {props.selected ? null : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="provider-pack-use-latest"
            aria-label="Use the latest version"
            disabled={props.actionsDisabled}
            onClick={props.onUse}
          >
            Use
            {props.pending ? <MutedAgentSpinner /> : null}
          </Button>
        )}
      </div>
      {props.notice === null ? null : (
        <p
          data-testid="provider-pack-latest-notice"
          className="mt-1.5 text-ui-xs text-destructive"
        >
          {props.notice.message}
        </p>
      )}
    </li>
  );
}

/** The chosen version once neither the channel nor this computer lists it. */
function UnlistedChosenRow(props: { readonly version: string }): JSX.Element {
  return (
    <li
      data-testid={`provider-pack-version-row-${props.version}`}
      data-version={props.version}
      className="w-full border-t border-border px-4 py-1.5"
    >
      <div className="flex min-h-7 w-full items-center gap-2">
        <span className="font-mono text-ui-sm text-foreground">
          {props.version}
        </span>
        <SelectedChip />
      </div>
    </li>
  );
}

function SelectedChip(): JSX.Element {
  return (
    <Badge variant="outline" data-testid="version-row-chip-selected">
      Selected
    </Badge>
  );
}

/**
 * The band below the list: how this pack learns about updates, and how it takes
 * them. One on-demand action on the left, one durable preference on the right.
 *
 * Outside the scrolling `<ul>` rather than `position: sticky` inside it: the
 * list is a sibling that scrolls its own overflow, so this row is always
 * visible by construction and never overlaps a row it is scrolling past.
 *
 * The band used to BE the `<label>`, so the whole width toggled the switch.
 * Splitting it costs that: the label now wraps only its own text and control.
 *
 * The label's own layout is conditional, because a host without the check
 * method is not a rare state - it is every host older than this release, for as
 * long as it stays older, plus the first paint on a supported host while the
 * capability hook is still failing closed. Those hosts keep the original band
 * exactly: `w-full justify-between`, text at the left edge and switch at the
 * right. With the button present the label clusters right instead. The switch
 * is pinned to the right edge either way, so when a manifest lands and the
 * button appears, the label's TEXT moves and no control does.
 */
function VersionManagerFooter(props: {
  readonly autoDownload: boolean;
  readonly policyPending: boolean;
  readonly actionsDisabled: boolean;
  readonly canCheckForUpdates: boolean;
  readonly checkPending: boolean;
  readonly checkNotice: PackDiscoveryCheckNotice | null;
  /** False on an environment page, where Updates is the only auto-download control. */
  readonly onEnvironmentPage: boolean;
  readonly onToggleAutoDownload: (next: boolean) => void;
  readonly onCheckForUpdates: () => void;
}): JSX.Element {
  const showAutoDownload = !props.onEnvironmentPage;
  const canCheck = props.canCheckForUpdates;
  if (!showAutoDownload && !canCheck && props.checkNotice === null) {
    return <VersionManagerCheckLiveStatus notice={null} />;
  }
  return (
    <div className="flex w-full shrink-0 flex-col gap-1.5 border-t border-border bg-foreground/5 px-4 py-2.5 text-ui-xs text-muted-foreground">
      {/*
        `flex-wrap` because nothing in this row can give width back: the Button
        primitive is `shrink-0 whitespace-nowrap` and the label is `shrink-0`
        too, so on the narrow-viewport popover (`max-w-safe-dvw` minus this
        band's padding) two labels, a switch and the gaps exceed the line and
        the popover's `overflow-hidden` CLIPS a control rather than adapting.
        Wrapping drops the label to a second line instead; the right-edge
        clustering below is unchanged whenever both do fit.
      */}
      <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2">
        {canCheck ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="provider-pack-discovery-check"
            disabled={props.actionsDisabled}
            // Its own check only soft-disables it: `disabled` would drop the
            // focus of the person who pressed it, before the answer arrives.
            aria-disabled={props.checkPending || undefined}
            className="aria-disabled:opacity-50"
            onClick={() => {
              if (!props.checkPending) props.onCheckForUpdates();
            }}
          >
            {props.checkPending ? <MutedAgentSpinner /> : null}
            Check for updates
          </Button>
        ) : null}
        {showAutoDownload ? (
          <label
            className={cn(
              "flex cursor-pointer items-center gap-2",
              canCheck ? "ml-auto shrink-0" : "w-full justify-between",
            )}
          >
            <span>Auto-download updates</span>
            {props.policyPending ? <MutedAgentSpinner /> : null}
            <Switch
              checked={props.autoDownload}
              onCheckedChange={props.onToggleAutoDownload}
              disabled={props.actionsDisabled}
              aria-label="Auto-download updates"
            />
          </label>
        ) : null}
      </div>
      {props.checkNotice !== null ? (
        // `aria-hidden` because the permanently mounted live region below is
        // what announces this; without it the sentence is read twice.
        <p
          data-testid="provider-pack-discovery-check-notice"
          aria-hidden="true"
          className={cn(
            "text-ui-xs",
            props.checkNotice.kind === "error"
              ? "text-destructive"
              : "text-muted-foreground",
          )}
        >
          {props.checkNotice.message}
        </p>
      ) : null}
      <VersionManagerCheckLiveStatus notice={props.checkNotice} />
    </div>
  );
}

/**
 * Screen-reader-only counterpart to the footer's check notice, which stays
 * `aria-hidden`.
 *
 * Mounted permanently and changing only its text, which is the point: a live
 * region inserted into the DOM together with its first content is the case
 * assistive tech most reliably misses. That matters more here than for the row
 * and banner notices, which accompany a visible change to the thing they are
 * about - a row's buttons, the banner. A check that answers "No changes found."
 * changes nothing else on screen, so a missed announcement leaves a
 * screen-reader user with no answer at all.
 *
 * `sr-only` is `position: absolute`, so this is not a flex item and adds no gap
 * to the band while it is empty. Same shape as
 * `WorktreeBranchPrefixLiveStatus`.
 */
function VersionManagerCheckLiveStatus(props: {
  readonly notice: PackDiscoveryCheckNotice | null;
}): JSX.Element {
  return (
    <span className="sr-only" role="status" aria-live="polite">
      {props.notice?.message ?? null}
    </span>
  );
}

function UpdateAvailableBanner(props: {
  readonly version: string;
  readonly actionLabel: "Download" | "Use";
  readonly canAction: boolean;
  readonly disabledReason: string | null;
  readonly notice: BannerNotice | null;
  readonly actionPending: boolean;
  readonly actionsDisabled: boolean;
  readonly onAction: (version: string) => void;
}): JSX.Element {
  return (
    <div
      data-testid="provider-pack-update-available-banner"
      className="flex w-full shrink-0 flex-col gap-2 border-b border-border bg-foreground/3 px-4 py-2.5"
    >
      <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-ui-sm text-foreground">
          New version <span className="font-semibold">{props.version}</span> is
          available.
        </p>
        <Button
          type="button"
          size="xs"
          data-testid="provider-pack-update-download"
          disabled={!props.canAction || props.actionsDisabled}
          onClick={() => props.onAction(props.version)}
        >
          {props.actionLabel}
          {props.actionPending ? <MutedAgentSpinner /> : null}
        </Button>
      </div>
      {props.disabledReason !== null ? (
        <p
          data-testid="provider-pack-update-banner-disabled-reason"
          className="text-ui-xs text-muted-foreground"
        >
          {props.disabledReason}
        </p>
      ) : null}
      {props.notice !== null ? (
        <p
          data-testid="provider-pack-update-banner-notice"
          className="text-ui-xs text-destructive"
        >
          {props.notice.message}
        </p>
      ) : null}
    </div>
  );
}

/** Both download controls honor the executing host's exact-version refusal. */
function downloadEligibilityWithMacosRefusal(
  eligibility: VersionDownloadEligibility,
  macosRefusal: string | null,
): VersionDownloadEligibility {
  return macosRefusal === null
    ? eligibility
    : { allowed: false, reason: macosRefusal };
}

function macosVersionRefusalMessage(
  refusedVersions: readonly ProviderMacosRequirement["refusedVersions"][number][],
  runningMacos: string | null,
  version: string,
): string | null {
  const refused = refusedVersions.find((entry) => entry.version === version);
  if (refused === undefined) return null;
  return runningMacos === null
    ? `Needs macOS ${refused.requiredMacos} or later.`
    : packVersionUseRefusalMessage({
        ok: false,
        code: "macos-ineligible",
        requiredMacos: refused.requiredMacos,
        runningMacos,
      });
}

function rowUseEligibility(
  row: ProviderPackVersion,
  macosRefusal: string | null,
  environmentPin: EnvironmentPackPinSelection | null,
): VersionUseEligibility {
  if (macosRefusal !== null) return { allowed: false, reason: macosRefusal };
  if (environmentPin === null) return versionUseEligibility(row);
  return environmentPinUseEligibility(
    row,
    environmentPin.pinnedVersion === row.version,
  );
}

/** Surface an available update on both computer and environment views. */
function updateAvailableHere(
  managedVersions: ProviderManagedVersions,
): ProviderManagedVersions["updateAvailable"] {
  return managedVersions.updateAvailable;
}

/** The environment's choice on an environment page, else the computer's; null follows the latest. */
function chosenVersion(
  managedVersions: ProviderManagedVersions,
  environmentPin: EnvironmentPackPinSelection | null,
): string | null {
  return environmentPin === null
    ? managedVersions.pinnedVersion
    : environmentPin.pinnedVersion;
}

type VersionRowProps = {
  readonly selection: JSX.Element | null;
  readonly row: ProviderPackVersion;
  readonly macosRefusal: string | null;
  readonly notice: RowNotice | null;
  /** The version this stays on, or null while it follows the latest. */
  readonly chosenVersion: string | null;
  /** Set on an environment page: the row selects a pin and writes nothing to the computer. */
  readonly environmentPin: EnvironmentPackPinSelection | null;
  readonly deleteArmed: boolean;
  readonly downloadPending: boolean;
  readonly usePending: boolean;
  readonly deletePending: boolean;
  readonly actionsDisabled: boolean;
  readonly onDownload: (version: string) => void;
  readonly onUse: (version: string) => void;
  readonly onArmDelete: (version: string) => void;
  readonly onDelete: (version: string) => void;
};

/**
 * ONE LINE PER VERSION: the number, at most one chip, one action.
 *
 * This row used to carry the number, up to three badges, a meta line that
 * repeated two of those badges, a condemned sentence that repeated the meta,
 * a `Use disabled: …` line, and up to three buttons. A list whose job is
 * "pick a version" was the hardest thing on the screen to read.
 *
 * That first pass moved the surplus into a hover card on the version number.
 * The card is now gone too, because hiding redundancy is not removing it —
 * three of its five lines restated the row. `Installed` was already told by
 * WHICH action the row offers (`Use` means installed, `Download` means not);
 * `pairs with this Traycer release` is the `Recommended` chip in prose; and
 * `Can't switch to it — …` became a second copy of the disabled `Use` button's
 * own tooltip the moment those buttons went icon-only. Size went with it: it
 * decides one question, "what do I delete to reclaim space", and a figure you
 * must hover each row in turn to collect is a poor way to answer it.
 *
 * Only the certification survived, as a chip, because it is the one thing here
 * that changes whether an ACTION IS REVERSIBLE — see `versionRowChip`.
 *
 * The card also cost more than its content. It made the version number a
 * focusable button with a ring, so a number read as an editable field, and its
 * content opened directly over the rows below it — a list you cannot see while
 * inspecting a member of it.
 *
 * Two things were never in the card and still are not, because a surface you
 * have to go find is the wrong home for them: live download progress, and the
 * notice returned by an action you just took.
 */
function VersionRow(props: VersionRowProps): JSX.Element {
  const {
    row,
    macosRefusal,
    notice,
    environmentPin,
    deleteArmed,
    downloadPending,
    usePending,
    deletePending,
    actionsDisabled,
    onDownload,
    onUse,
    onArmDelete,
    onDelete,
  } = props;

  // On a computer's own page Current already says it: the chosen version is
  // the one that runs.
  const selected =
    props.chosenVersion === row.version &&
    (environmentPin !== null || !row.current);
  const download = downloadEligibilityWithMacosRefusal(
    versionDownloadEligibility(row),
    macosRefusal,
  );
  const useElig = rowUseEligibility(row, macosRefusal, environmentPin);
  const del = versionDeleteEligibility(row);
  const chip = versionRowChip(row);
  const trouble = macosRefusal ?? versionTroubleLine(row);
  const greyed =
    macosRefusal !== null || isBlockingCertification(row.certification);

  const showFetch =
    environmentPin === null && versionShowsInstallFetchAction(row);
  const fetchLabel = versionInstallFetchLabel(row);

  return (
    <li
      data-testid={`provider-pack-version-row-${row.version}`}
      data-version={row.version}
      className={cn(
        "w-full border-t border-border px-4 py-1.5",
        greyed && "opacity-70",
      )}
    >
      <div className="flex w-full items-center gap-2">
        <span className="font-mono text-ui-sm text-foreground">
          {row.version}
        </span>
        {chip === null ? null : <VersionChip chip={chip} />}
        {selected ? <SelectedChip /> : null}
        <span className="flex-1" />
        <VersionRowActions
          row={row}
          download={download}
          useElig={useElig}
          del={del}
          labelledUse={environmentPin !== null}
          showUse={
            environmentPin !== null ||
            (row.installState.status === "installed" && !row.current)
          }
          showDelete={
            props.selection === null &&
            environmentPin === null &&
            versionShowsDeleteAction(row)
          }
          showFetch={showFetch}
          fetchLabel={fetchLabel}
          deleteArmed={deleteArmed}
          downloadPending={downloadPending}
          usePending={usePending}
          deletePending={deletePending}
          actionsDisabled={actionsDisabled}
          onDownload={onDownload}
          onUse={onUse}
          onArmDelete={onArmDelete}
          onDelete={onDelete}
        />
        {props.selection}
      </div>

      {row.installState.status === "downloading" ? (
        <DownloadProgress percent={row.installState.percent} />
      ) : null}

      <VersionRowFootnote notice={notice} trouble={trouble} />
    </li>
  );
}

/**
 * At most ONE line under a row, and the action notice wins.
 *
 * Both answer "what is wrong here", but the notice is the fresher answer — it
 * is the outcome of something the user just did, whereas the trouble line is
 * the standing state they did it FROM. Stacking them shows a refusal directly
 * above the condition that caused it, which reads as two separate problems.
 */
function VersionRowFootnote(props: {
  readonly notice: RowNotice | null;
  readonly trouble: string | null;
}): JSX.Element | null {
  if (props.notice !== null) {
    return (
      <p
        data-testid="version-row-notice"
        className={cn(
          "mt-1.5 text-ui-xs",
          props.notice.kind === "error"
            ? "text-destructive"
            : "text-muted-foreground",
        )}
      >
        {props.notice.message}
      </p>
    );
  }
  if (props.trouble === null) return null;
  return (
    <p
      data-testid="version-row-trouble"
      className="mt-1.5 text-ui-xs text-muted-foreground"
    >
      {props.trouble}
    </p>
  );
}

function VersionChip(props: { readonly chip: VersionRowChip }): JSX.Element {
  const style = chipStyle(props.chip.tone);
  return (
    <Badge
      variant={style.variant}
      className={style.className}
      data-testid={`version-row-chip-${props.chip.tone}`}
    >
      {props.chip.label}
    </Badge>
  );
}

type ChipStyle = {
  readonly variant: "default" | "destructive" | "outline";
  readonly className: string | undefined;
};

/**
 * Tone → Badge styling, loudest first.
 *
 * `recommended` used to be `secondary`, which is a fill this surface cannot
 * carry: `--secondary` is identical to `--popover` in the amoled and
 * traycer-green dark presets, so the chip was invisible on exactly the themes
 * that collapse it — the same class of defect as the repo's `bg-muted` rule,
 * one token over, and one the `bg-muted` lint cannot see. `outline` is safe by
 * construction because `--border` never collapses.
 *
 * `unpublished` is the same outline with the text dimmed. That is deliberate:
 * a chip warning you that deleting is permanent should be READABLE, not
 * ALARMING — alarm belongs to `blocked`, which is a refusal.
 */
function chipStyle(tone: VersionRowChip["tone"]): ChipStyle {
  if (tone === "current") return { variant: "default", className: undefined };
  if (tone === "blocked") {
    return { variant: "destructive", className: undefined };
  }
  if (tone === "unpublished") {
    return { variant: "outline", className: "text-muted-foreground" };
  }
  return { variant: "outline", className: undefined };
}

function VersionRowActions(props: {
  readonly row: ProviderPackVersion;
  readonly download: VersionDownloadEligibility;
  readonly useElig: VersionUseEligibility;
  readonly del: VersionDeleteEligibility;
  readonly labelledUse: boolean;
  readonly showUse: boolean;
  readonly showDelete: boolean;
  readonly showFetch: boolean;
  readonly fetchLabel: "Download" | "Retry";
  readonly deleteArmed: boolean;
  readonly downloadPending: boolean;
  readonly usePending: boolean;
  readonly deletePending: boolean;
  readonly actionsDisabled: boolean;
  readonly onDownload: (version: string) => void;
  readonly onUse: (version: string) => void;
  readonly onArmDelete: (version: string) => void;
  readonly onDelete: (version: string) => void;
}): JSX.Element {
  const {
    row,
    download,
    useElig,
    del,
    showUse,
    showDelete,
    showFetch,
    fetchLabel,
    deleteArmed,
    downloadPending,
    usePending,
    deletePending,
    actionsDisabled,
    onDownload,
    onUse,
    onArmDelete,
    onDelete,
  } = props;

  const downloading = row.installState.status === "downloading";
  const fetchDisabled = actionsDisabled || !download.allowed;
  const useDisabled = actionsDisabled || !useElig.allowed;
  const fetchTooltip = download.allowed ? null : download.reason;
  const useTooltip = useElig.allowed ? null : useElig.reason;

  return (
    <div className="flex shrink-0 items-center gap-1">
      {downloading ? (
        // The button carries only "something is happening"; the progress bar
        // below the row carries how far along. A word here duplicated the bar.
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          disabled
          aria-label={`Downloading ${row.version}`}
        >
          <MutedAgentSpinner />
        </Button>
      ) : null}

      {showFetch ? (
        <ActionButton
          label={fetchLabel}
          version={row.version}
          icon={fetchLabel === "Retry" ? RotateCw : Download}
          disabled={fetchDisabled}
          tooltip={fetchTooltip}
          pending={downloadPending}
          onClick={() => onDownload(row.version)}
        />
      ) : null}

      {showUse ? (
        <VersionRowUseAction
          labelledUse={props.labelledUse}
          version={row.version}
          disabled={useDisabled}
          tooltip={useTooltip}
          pending={usePending}
          onUse={onUse}
        />
      ) : null}

      {showDelete ? (
        <DeleteAction
          version={row.version}
          armed={deleteArmed}
          eligibility={del}
          pending={deletePending}
          actionsDisabled={actionsDisabled}
          onArm={onArmDelete}
          onConfirm={onDelete}
        />
      ) : null}
    </div>
  );
}

function VersionRowUseAction(props: {
  readonly labelledUse: boolean;
  readonly version: string;
  readonly disabled: boolean;
  readonly tooltip: string | null;
  readonly pending: boolean;
  readonly onUse: (version: string) => void;
}): JSX.Element {
  if (props.labelledUse) {
    return (
      <TooltipWrapper
        label={props.tooltip}
        side="top"
        sideOffset={4}
        align="center"
      >
        <span className="inline-flex">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={props.disabled}
            aria-label={`Use ${props.version}`}
            onClick={() => props.onUse(props.version)}
          >
            {props.pending ? <MutedAgentSpinner /> : null}
            Use
          </Button>
        </span>
      </TooltipWrapper>
    );
  }
  return (
    <ActionButton
      label="Use"
      version={props.version}
      icon={Check}
      disabled={props.disabled}
      tooltip={props.tooltip}
      pending={props.pending}
      onClick={() => props.onUse(props.version)}
    />
  );
}

/**
 * Delete, in its two shapes.
 *
 * Disabled it stays an icon and explains itself through the tooltip, from
 * `versionDeleteEligibility` — one reason string, whether the block is "this is
 * the version you are running" or "quarantine is holding these bytes". The
 * component no longer decides which blocks exist; asking the model is what
 * keeps a new block from silently rendering no control at all.
 *
 * Armed it becomes a word, which is the whole mechanism: nothing about a second
 * click on an unchanged icon tells the user their first click registered as a
 * request rather than as the deletion.
 */
function DeleteAction(props: {
  readonly version: string;
  readonly armed: boolean;
  readonly eligibility: VersionDeleteEligibility;
  readonly pending: boolean;
  readonly actionsDisabled: boolean;
  readonly onArm: (version: string) => void;
  readonly onConfirm: (version: string) => void;
}): JSX.Element {
  if (props.armed && props.eligibility.allowed) {
    return (
      <ArmedDeleteButton
        version={props.version}
        pending={props.pending}
        disabled={props.actionsDisabled}
        onConfirm={props.onConfirm}
      />
    );
  }

  return (
    <ActionButton
      label="Delete"
      version={props.version}
      icon={Trash2}
      destructive
      disabled={props.actionsDisabled || !props.eligibility.allowed}
      tooltip={props.eligibility.allowed ? null : props.eligibility.reason}
      pending={props.pending}
      testId={props.eligibility.allowed ? undefined : "delete-disabled-blocked"}
      onClick={() => props.onArm(props.version)}
    />
  );
}

/**
 * The armed half of the two-step delete, split out for the focus effect.
 *
 * Arming REPLACES a DOM node rather than restyling one: the trash
 * `ActionButton` (tooltip → span → button) unmounts and this button mounts in
 * its place. Whatever the pointer does, that drops a keyboard user's focus to
 * `<body>`, so the second press of a two-press flow has nothing to land on and
 * the state change is never announced — the confirmation step becomes a
 * mouse-only affordance. Focusing on mount is what keeps the two presses on one
 * control, and it is imperative because `jsx-a11y` forbids the `autoFocus` prop.
 *
 * The visible word can't carry the version the way the icon buttons' labels do
 * ("Delete?" has to stay short), so the accessible name restates it: in a
 * five-row list an unqualified "Delete?" names no version at all.
 */
function ArmedDeleteButton(props: {
  readonly version: string;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onConfirm: (version: string) => void;
}): JSX.Element {
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    confirmRef.current?.focus();
  }, []);

  return (
    <Button
      ref={confirmRef}
      type="button"
      size="xs"
      variant="destructive"
      data-testid={`version-delete-confirm-${props.version}`}
      disabled={props.disabled}
      aria-label={`Confirm delete ${props.version}`}
      onClick={() => props.onConfirm(props.version)}
    >
      Delete?
      {props.pending ? <MutedAgentSpinner /> : null}
    </Button>
  );
}

/**
 * One icon-only row control.
 *
 * `label` does triple duty — the accessible name (with the version appended, so
 * the buttons of a five-row list are distinguishable), the tooltip when the
 * control is live, and the thing a refusal replaces when it is not. A tooltip
 * is therefore ALWAYS rendered: an icon button with nothing to hover is a
 * guessing game, which is the standing cost of dropping the words and the
 * reason this component has no "no tooltip" path.
 */
function ActionButton(props: {
  readonly label: string;
  readonly version: string;
  readonly icon: LucideIcon;
  readonly disabled: boolean;
  readonly tooltip: string | null;
  readonly pending: boolean;
  readonly destructive?: boolean;
  readonly testId?: string;
  readonly onClick: () => void;
}): JSX.Element {
  const Icon = props.icon;
  const accessibleName = `${props.label} ${props.version}`;

  const button = (
    <Button
      type="button"
      size="icon-sm"
      variant={props.destructive === true ? "destructive-ghost" : "ghost"}
      disabled={props.disabled}
      data-testid={props.testId}
      aria-label={accessibleName}
      onClick={props.onClick}
    >
      {props.pending ? <MutedAgentSpinner /> : <Icon aria-hidden="true" />}
    </Button>
  );

  return (
    <TooltipWrapper
      label={props.tooltip ?? accessibleName}
      side="top"
      sideOffset={4}
      align="center"
    >
      {/*
        The span is load-bearing on the disabled path: `disabled` buttons emit
        no pointer events, so a tooltip bound to the button itself never opens
        for exactly the states whose reason the user most needs.
      */}
      <span className="inline-flex">{button}</span>
    </TooltipWrapper>
  );
}

function DownloadProgress(props: {
  readonly percent: number | null;
}): JSX.Element {
  // percent null = sibling host owns the transfer — indeterminate, not error.
  if (props.percent === null) {
    return (
      <div
        data-testid="download-progress-indeterminate"
        className="mt-2 h-1 w-full max-w-xs overflow-hidden rounded-full bg-foreground/8"
        role="progressbar"
        aria-valuetext="Download in progress on another host"
        aria-busy="true"
      >
        <div className="h-full w-1/3 animate-pulse rounded-full bg-primary" />
      </div>
    );
  }
  const clamped = Math.min(100, Math.max(0, Math.round(props.percent)));
  return (
    <div
      data-testid="download-progress-determinate"
      className="mt-2 h-1 w-full max-w-xs overflow-hidden rounded-full bg-foreground/8"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
    >
      <div
        className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out"
        style={{ width: `${String(clamped)}%` }}
      />
    </div>
  );
}
