import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import { canonicalEnvOverrideKey } from "@traycer/protocol/host/environment/env-override-key";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useHostsListNavigation } from "@/components/settings/hosts/hosts-list-navigation";
import {
  projectEnvItemsForHost,
  useHostLiveReadiness,
} from "@/components/settings/hosts/tabs/providers/use-host-live-readiness";
import { useHostProviderExistingAuth } from "@/components/settings/hosts/tabs/host-provider-standing";
import { resolveCloudProviderEnabled } from "@/hooks/environment/use-provider-environment-items";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import type { HostOverrideSummaryEntry } from "@/hooks/environment/use-host-overrides-summary-query";
import { useSaveNotice } from "@/hooks/environment/use-save-notice";
import type { SaveNotice } from "@/lib/environment/settings-save-follow";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { altLabel, altSpokenLabel } from "@/lib/keybindings/platform";
import type { HostOverviewTab } from "@/components/settings/panels/host-overview.definitions";

export type SaveAndNextField =
  | {
      readonly providerId: null;
      readonly kind: "variable" | "host_variable" | "shell";
      readonly key: string;
    }
  | {
      readonly providerId: ProviderId;
      readonly kind: "env_override" | "host_env_override" | "cli_path";
      readonly key: string;
    };

export type SaveAndNextButtonProps =
  | {
      /** Exact field identity on the current host; shown only when the next host in the list has it. */
      readonly field: SaveAndNextField;
      readonly disabled: boolean;
      /** Saves the current host's draft; resolves true when the write settled and the cache is updated, false to stay. */
      readonly save: () => Promise<boolean>;
    }
  | {
      /** A provider-specific check for CLI paths, or a fallback outside the queue. */
      readonly field: SaveAndNextField;
      readonly hasField: (hostId: string) => boolean;
      readonly disabled: boolean;
      /** Saves the current host's draft; resolves true when the write settled and the cache is updated, false to stay. */
      readonly save: () => Promise<boolean>;
    }
  | {
      /** Whether the host with this id has the field being edited; the button shows only when the next host in the list does. */
      readonly hasField: (hostId: string) => boolean;
      readonly disabled: boolean;
      /** Saves the current host's draft; resolves true when the write settled and the cache is updated, false to stay. */
      readonly save: () => Promise<boolean>;
    };

export interface SaveAndNextArrival {
  readonly token: number;
  readonly environmentId: string | null;
  readonly tab: HostOverviewTab;
  readonly fromHostId: string | null;
  readonly hostId: string;
  readonly field: SaveAndNextField;
}

export interface SaveAndNextShortcutRegistration {
  readonly getButton: () => HTMLButtonElement | null;
  readonly isDisabled: () => boolean;
  readonly advance: () => void;
}

export interface SaveAndNextQueue {
  readonly captureNotice: () => SaveNotice;
  readonly hostHasField: (
    targetHostId: string,
    field: SaveAndNextField,
  ) => boolean;
  readonly readNavigationGeneration: () => number;
  readonly claimAdvance: (press: AdvancePress) => (() => void) | null;
  readonly isAdvancePending: boolean;
  readonly tryPrepareArrival: (press: AdvancePress) => boolean;
  readonly registerEditor: (
    registration: SaveAndNextShortcutRegistration,
  ) => () => void;
}

const SaveAndNextQueueContext = createContext<SaveAndNextQueue | null>(null);

function hasConfirmedVariableAddition(
  entries: readonly HostOverrideSummaryEntry[],
  key: string,
): boolean {
  return entries.some(
    (entry) => entry.kind === "host_variable" && entry.key === key,
  );
}

function hasConfirmedProviderEnvAddition(
  entries: readonly HostOverrideSummaryEntry[],
  harnessId: string,
  varName: string,
): boolean {
  const prefixed = `${harnessId}:${varName}`;
  return entries.some(
    (entry) =>
      entry.kind === "host_env_override" &&
      entry.harnessId === harnessId &&
      (entry.key === varName || entry.key === prefixed),
  );
}

/**
 * Checks whether `targetHostId` exposes `field` via its effective OS projection
 * of the environment's items or a confirmed per-host addition in `summaryByHostId`.
 * Never infers a host-only addition on a peer.
 */
function resolveHostHasSaveAndNextField(input: {
  readonly targetHostId: string;
  readonly field: SaveAndNextField;
  readonly envItems: readonly ConfigurationItem[] | null;
  readonly hostOsById: ReadonlyMap<string, HostOs | null>;
  readonly summaryByHostId: ReadonlyMap<
    string,
    readonly HostOverrideSummaryEntry[]
  > | null;
}): boolean {
  const { targetHostId, field, envItems, hostOsById, summaryByHostId } = input;
  if (field.kind === "shell") return true;
  // The override summary cannot prove a provider is enabled on another host.
  if (field.kind === "cli_path") return false;

  const targetOs = hostOsById.get(targetHostId) ?? null;
  const summaryEntries = summaryByHostId?.get(targetHostId) ?? [];

  if (field.providerId === null) {
    const projected =
      envItems !== null &&
      projectEnvItemsForHost(envItems, "variable", targetOs, null).some(
        (item) => item.key === field.key,
      );
    return projected || hasConfirmedVariableAddition(summaryEntries, field.key);
  }

  const harnessId = harnessIdOfProvider(field.providerId);
  const prefix = `${harnessId}:`;
  const fullKey = `${prefix}${field.key}`;
  const projected =
    envItems !== null &&
    projectEnvItemsForHost(envItems, "env_override", targetOs, prefix).some(
      (item) => canonicalEnvOverrideKey(item.key) === fullKey,
    );
  return (
    projected ||
    hasConfirmedProviderEnvAddition(summaryEntries, harnessId, field.key)
  );
}

function isHiddenSubtree(element: Element): boolean {
  return (
    element.closest(
      '[data-state="inactive"], [hidden], [aria-hidden="true"]',
    ) !== null
  );
}

function isNativeOrAriaPopupTarget(target: Element | null): boolean {
  if (target === null) return false;
  if (target instanceof HTMLSelectElement) return true;
  return (
    target.closest(
      '[role="combobox"], [role="listbox"], [role="menu"], [aria-haspopup]:not([aria-haspopup="false"])',
    ) !== null
  );
}

interface VisibleShortcutEntry {
  readonly editor: HTMLElement;
  readonly registration: SaveAndNextShortcutRegistration;
}

function collectVisibleRegistrations(
  detailContainer: HTMLElement,
  registrations: ReadonlySet<SaveAndNextShortcutRegistration>,
): readonly VisibleShortcutEntry[] {
  const visibleEntries: VisibleShortcutEntry[] = [];
  for (const registration of registrations) {
    const button = registration.getButton();
    if (button === null || !button.isConnected) continue;
    if (!detailContainer.contains(button) || isHiddenSubtree(button)) continue;
    const editor =
      button.closest<HTMLElement>("[data-save-and-next-editor]") ??
      button.parentElement;
    if (editor !== null) {
      visibleEntries.push({ editor, registration });
    }
  }
  return visibleEntries;
}

function findEntryContaining(
  visibleEntries: readonly VisibleShortcutEntry[],
  element: Element,
): SaveAndNextShortcutRegistration | null {
  for (const entry of visibleEntries) {
    if (entry.editor.contains(element)) {
      return entry.registration;
    }
  }
  return null;
}

function resolveFocusedElementInDetail(
  detailContainer: HTMLElement,
): HTMLElement | null {
  const { activeElement } = document;
  if (
    activeElement instanceof HTMLElement &&
    detailContainer.contains(activeElement) &&
    !isHiddenSubtree(activeElement) &&
    !isNativeOrAriaPopupTarget(activeElement)
  ) {
    return activeElement;
  }
  return null;
}

function findMatchingShortcutRegistration(
  detailContainer: HTMLElement,
  targetElement: Element | null,
  registrations: ReadonlySet<SaveAndNextShortcutRegistration>,
): SaveAndNextShortcutRegistration | null {
  if (targetElement !== null && isHiddenSubtree(targetElement)) {
    return null;
  }
  const visibleEntries = collectVisibleRegistrations(
    detailContainer,
    registrations,
  );
  if (targetElement !== null && detailContainer.contains(targetElement)) {
    const byTarget = findEntryContaining(visibleEntries, targetElement);
    if (byTarget !== null) return byTarget;
    if (targetElement.closest("[data-save-and-next-editor]") !== null) {
      return null;
    }
  }
  const active = resolveFocusedElementInDetail(detailContainer);
  return active === null ? null : findEntryContaining(visibleEntries, active);
}

function dispatchSaveAndNextShortcut(input: {
  readonly event: globalThis.KeyboardEvent;
  readonly detailContainer: HTMLElement;
  readonly hasBlockingOverlay: boolean;
  readonly registrations: ReadonlySet<SaveAndNextShortcutRegistration>;
}): boolean {
  const { event, detailContainer, hasBlockingOverlay, registrations } = input;
  if (event.defaultPrevented) return false;
  if (
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.key !== "ArrowDown"
  ) {
    return false;
  }
  const targetElement = event.target instanceof Element ? event.target : null;
  if (isNativeOrAriaPopupTarget(targetElement) || hasBlockingOverlay) {
    return false;
  }
  const matched = findMatchingShortcutRegistration(
    detailContainer,
    targetElement,
    registrations,
  );
  if (matched === null) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat && !matched.isDisabled()) {
    matched.advance();
  }
  return true;
}

function hasBlockingFloatingOverlay(detailContainer: HTMLElement): boolean {
  if (
    document.querySelector(
      '[role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
    ) !== null
  ) {
    return true;
  }
  const dialogs = document.querySelectorAll('[role="dialog"]');
  for (const dialog of dialogs) {
    if (!dialog.contains(detailContainer)) {
      return true;
    }
  }
  return false;
}

export interface NextCliHost {
  readonly hostId: string;
  readonly environmentId: string;
  readonly items: readonly ConfigurationItem[];
  readonly itemsReady: boolean;
}

export function CliSaveAndNext(props: {
  readonly target: NextCliHost;
  readonly providerId: ProviderId;
  readonly disabled: boolean;
  readonly save: () => Promise<boolean>;
}): ReactNode {
  const { target, providerId } = props;
  const enabled = useCliDestinationEnabled(target, providerId);
  const eligibleHostId = enabled ? target.hostId : null;

  return (
    <SaveAndNextButton
      field={{
        kind: "cli_path",
        providerId,
        key: harnessIdOfProvider(providerId),
      }}
      hasField={(candidate) => candidate === eligibleHostId}
      disabled={props.disabled}
      save={props.save}
    />
  );
}

function useCliDestinationEnabled(
  target: NextCliHost,
  providerId: ProviderId,
): boolean {
  const { hostId, environmentId, items, itemsReady } = target;
  const { liveReadable, client } = useHostLiveReadiness({
    hostId,
    environmentId,
  });
  // Observe the destination's existing provider list without dialing or waking it.
  const providers = useProvidersListForClient(client, {
    enabled: false,
    subscribed: liveReadable,
  });
  const { hasExistingAuth } = useHostProviderExistingAuth({
    environmentId,
    items,
    itemsReady,
    liveReadable,
    liveProviders: providers.isSuccess ? providers.data.providers : undefined,
  });
  return (
    itemsReady &&
    resolveCloudProviderEnabled({
      providerId,
      items,
      hasExistingAuth: hasExistingAuth(providerId),
    })
  );
}

// The editor can disappear or start showing another candidate during a save.
// Follow the pressed host until settlement, independently of that editor.
function PendingCliDestination(props: {
  readonly target: NextCliHost;
  readonly providerId: ProviderId;
  readonly report: (enabled: boolean) => void;
}): ReactNode {
  const { report } = props;
  const enabled = useCliDestinationEnabled(props.target, props.providerId);
  useLayoutEffect(() => {
    report(enabled);
    return () => report(false);
  }, [enabled, report]);
  return null;
}

/**
 * Provides Save and next field-presence checks, one-press advance locking, and
 * target-scoped `Alt+ArrowDown` shortcut dispatch around the Hosts detail pane.
 */
export function SaveAndNextQueueProvider(props: {
  readonly enabled: boolean;
  readonly environmentId: string | null;
  readonly editableHostIds: readonly string[];
  readonly detailContainer: HTMLDivElement | null;
  readonly envItems: readonly ConfigurationItem[] | null;
  readonly hostOsById: ReadonlyMap<string, HostOs | null>;
  readonly summaryByHostId: ReadonlyMap<
    string,
    readonly HostOverrideSummaryEntry[]
  > | null;
  readonly readNavigationGeneration: () => number;
  readonly prepareArrival: (
    toHostId: string,
    field: SaveAndNextField | null,
  ) => void;
  readonly children: (
    hostHasField: (targetHostId: string, field: SaveAndNextField) => boolean,
  ) => ReactNode;
}): ReactNode {
  const {
    enabled,
    detailContainer,
    envItems,
    hostOsById,
    summaryByHostId,
    readNavigationGeneration,
    prepareArrival,
    children,
  } = props;

  const editorRegistrationsRef = useRef(
    new Set<SaveAndNextShortcutRegistration>(),
  );
  const registerEditor = useCallback(
    (registration: SaveAndNextShortcutRegistration): (() => void) => {
      editorRegistrationsRef.current.add(registration);
      return () => {
        editorRegistrationsRef.current.delete(registration);
      };
    },
    [],
  );

  const activeAdvance = useRef<AdvancePress | null>(null);
  const [pending, setPending] = useState<AdvancePress | null>(null);
  const eligibleCliPress = useRef<AdvancePress | null>(null);
  const reportCliEnabled = useCallback(
    (available: boolean) => {
      eligibleCliPress.current = available ? pending : null;
    },
    [pending],
  );
  const claimAdvance = useCallback(
    (press: AdvancePress): (() => void) | null => {
      if (activeAdvance.current !== null) return null;
      activeAdvance.current = press;
      setPending(press);
      return () => {
        if (activeAdvance.current !== press) return;
        activeAdvance.current = null;
        setPending(null);
      };
    },
    [],
  );
  const isAdvancePending = pending !== null;

  const hostHasField = useCallback(
    (targetHostId: string, field: SaveAndNextField): boolean =>
      resolveHostHasSaveAndNextField({
        targetHostId,
        field,
        envItems,
        hostOsById,
        summaryByHostId,
      }),
    [envItems, hostOsById, summaryByHostId],
  );

  // A successful save can unmount the button before its continuation runs.
  // Keep the pressed destination, but check the latest committed field list.
  const currentHostHasField = useRef(hostHasField);
  useLayoutEffect(() => {
    currentHostHasField.current = hostHasField;
  }, [hostHasField]);

  useEffect(() => {
    if (!enabled || detailContainer === null) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      dispatchSaveAndNextShortcut({
        event,
        detailContainer,
        hasBlockingOverlay: hasBlockingFloatingOverlay(detailContainer),
        registrations: editorRegistrationsRef.current,
      });
    };
    detailContainer.addEventListener("keydown", onKeyDown);
    return () => {
      detailContainer.removeEventListener("keydown", onKeyDown);
    };
  }, [detailContainer, enabled]);

  // Saving can unmount the editor. Its notice belongs to the page and viewer.
  const captureNotice = useSaveNotice();
  const queue = useMemo<SaveAndNextQueue | null>(
    () =>
      enabled
        ? {
            captureNotice,
            hostHasField,
            readNavigationGeneration,
            claimAdvance,
            isAdvancePending,
            tryPrepareArrival: (press) => {
              const { toHostId, field } = press;
              if (
                field !== null &&
                (field.kind === "cli_path"
                  ? eligibleCliPress.current !== press
                  : !currentHostHasField.current(toHostId, field))
              ) {
                return false;
              }
              prepareArrival(toHostId, field);
              return true;
            },
            registerEditor,
          }
        : null,
    [
      captureNotice,
      claimAdvance,
      enabled,
      hostHasField,
      isAdvancePending,
      prepareArrival,
      readNavigationGeneration,
      registerEditor,
    ],
  );

  return (
    <SaveAndNextQueueContext.Provider value={queue}>
      {enabled &&
      pending?.field?.kind === "cli_path" &&
      props.editableHostIds.includes(pending.toHostId) &&
      props.environmentId !== null &&
      envItems !== null ? (
        <PendingCliDestination
          target={{
            hostId: pending.toHostId,
            environmentId: props.environmentId,
            items: envItems,
            itemsReady: true,
          }}
          providerId={pending.field.providerId}
          report={reportCliEnabled}
        />
      ) : null}
      {children(hostHasField)}
    </SaveAndNextQueueContext.Provider>
  );
}

interface AdvancePress {
  readonly fromHostId: string;
  readonly toHostId: string;
  readonly field: SaveAndNextField | null;
  readonly navigationGeneration: number | null;
}

interface AdvanceResult {
  readonly saved: boolean;
  readonly press: AdvancePress;
}

function resolveCandidateHasField(
  props: SaveAndNextButtonProps,
  queue: SaveAndNextQueue | null,
  candidate: string | null,
): boolean {
  if (candidate === null) return false;
  if ("field" in props) {
    if (queue !== null && props.field.kind !== "cli_path") {
      return queue.hostHasField(candidate, props.field);
    }
    return "hasField" in props ? props.hasField(candidate) : false;
  }
  return props.hasField(candidate);
}

function useAdvanceMutation(props: SaveAndNextButtonProps) {
  // Recheck before dispatch. The queue owns the check after settlement.
  const cliCheck =
    "field" in props && props.field.kind === "cli_path" && "hasField" in props
      ? props.hasField
      : null;
  const latestCliCheck = useRef(cliCheck);
  useLayoutEffect(() => {
    latestCliCheck.current = cliCheck;
  }, [cliCheck]);
  return usePressCapturedMutation<AdvanceResult, unknown, AdvancePress, null>(
    () => null,
    {
      mutationFn: async (press) => {
        let saved = false;
        try {
          if (latestCliCheck.current?.(press.toHostId) !== false) {
            saved = await props.save();
          }
        } catch {
          saved = false;
        }
        return { saved, press };
      },
    },
  );
}

/**
 * "Save and next → <host> ⌥↓": saves, then moves to the next host in the list as shown. Also owns the Alt+ArrowDown handling.
 *
 * The next host is read when the press happens, before the save: a save that
 * undoes the host's last difference leaves it in the Differs list only by
 * being kept there, and reading the list afterwards could skip a host. One
 * save at a time, claimed at the press; the page moves only once that save
 * has settled, and stays on the host when it did not or when another host
 * was chosen while it ran.
 */
export function SaveAndNextButton(props: SaveAndNextButtonProps): ReactNode {
  const navigation = useHostsListNavigation();
  const queue = useContext(SaveAndNextQueueContext);
  const write = useWriteSlot<"save-and-next">();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const currentHostId = navigation?.currentHostId ?? null;
  const candidate =
    navigation === null || currentHostId === null
      ? null
      : navigation.readNextHostId(currentHostId);
  const field = "field" in props ? props.field : null;
  const nextHostId = resolveCandidateHasField(props, queue, candidate)
    ? candidate
    : null;
  const mutation = useAdvanceMutation(props);
  const ownPending = write.holder !== null;
  const pressDisabled =
    props.disabled || ownPending || (queue?.isAdvancePending ?? false);
  const press = (): void => {
    if (pressDisabled || currentHostId === null || nextHostId === null) {
      return;
    }
    const releaseLocal = write.take("save-and-next");
    if (releaseLocal === null) return;
    const pressed: AdvancePress = {
      fromHostId: currentHostId,
      toHostId: nextHostId,
      field,
      navigationGeneration: queue?.readNavigationGeneration() ?? null,
    };
    const releaseQueue =
      queue === null ? () => undefined : queue.claimAdvance(pressed);
    if (releaseQueue === null) {
      releaseLocal();
      return;
    }
    const notice = queue?.captureNotice();
    void mutation
      .mutateAsync(pressed)
      .then((result) => {
        if (!result.saved || navigation === null) return;
        // A click, tab/scope change, or leaving detail during the save wins.
        if (navigation.readCurrentHostId() !== result.press.fromHostId) return;
        if (
          queue !== null &&
          result.press.navigationGeneration !== null &&
          queue.readNavigationGeneration() !== result.press.navigationGeneration
        ) {
          return;
        }
        if (queue !== null && !queue.tryPrepareArrival(result.press)) {
          if (notice?.shows()) {
            const from = navigation.hostLabel(result.press.fromHostId);
            const to = navigation.hostLabel(result.press.toHostId);
            const id = toast.info(
              `Saved on ${from}. Stayed here because this setting is unavailable on ${to}.`,
            );
            notice.hold(() => toast.dismiss(id));
          }
          return;
        }
        navigation.selectHost(result.press.toHostId);
      })
      .catch(() => undefined)
      .finally(() => {
        releaseQueue();
        releaseLocal();
      });
  };
  const pressDisabledRef = useRef(pressDisabled);
  const pressRef = useRef(press);
  useEffect(() => {
    pressDisabledRef.current = pressDisabled;
    pressRef.current = press;
  });
  const shown = navigation !== null && nextHostId !== null;
  useEffect(() => {
    if (!shown) return undefined;
    if (queue !== null) {
      return queue.registerEditor({
        getButton: () => buttonRef.current,
        isDisabled: () => pressDisabledRef.current,
        advance: () => pressRef.current(),
      });
    }
    return navigation.registerAdvance(() => pressRef.current());
  }, [shown, navigation, queue]);
  if (!shown) return null;
  const chord = `${altLabel()}↓`;
  return (
    <Button
      ref={buttonRef}
      type="button"
      variant="outline"
      size="sm"
      // A long next-host name truncates inside a narrow row.
      className="max-w-full min-w-0 shrink"
      aria-disabled={pressDisabled ? true : undefined}
      aria-keyshortcuts="Alt+ArrowDown"
      aria-label={`Save and next, ${navigation.hostLabel(nextHostId)}, ${altSpokenLabel()} Down`}
      onClick={press}
      data-testid="hosts-save-and-next"
    >
      {ownPending ? (
        <AgentSpinningDots
          className={undefined}
          testId="hosts-save-and-next-pending"
          variant={undefined}
        />
      ) : null}
      Save and next
      <ArrowRight aria-hidden />
      <span className="min-w-0 truncate font-semibold">
        {navigation.hostLabel(nextHostId)}
      </span>
      <Kbd>{chord}</Kbd>
    </Button>
  );
}
