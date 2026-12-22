import {
  useEffectEvent,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import type { HostListSourceKey } from "@/components/settings/host-scope/use-host-options";
import {
  HOST_LISTS_BLOCKER_IDENTITY,
  useSettingsHostEntry,
} from "@/components/settings/host-scope/use-settings-host-entry";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

/**
 * A Providers deep link that names a computer (a chat banner's Sign in, the
 * model picker's account link) belongs to that computer's own configuration.
 * Settings first moves its Environment pick there through the Settings host
 * entry, as switching to its environment on Settings ▸ Environments would. Only then can the
 * selected source consume the provider and sign-in intent. A link naming no
 * computer that comes with a Settings host entry of its own (Usage's Manage
 * provider carries the computer it shows) waits for that entry the same way.
 */
interface ProvidersDeepLinkEntry {
  /** Nothing on the page may mount: a rail mounted now spends the link. */
  readonly holding: boolean;
  /** The Settings host entry the hold waits on. */
  readonly placing: ProvidersDeepLinkPlacement | null;
}

interface ProvidersDeepLinkPlacement {
  readonly hostId: string;
  readonly act: number;
  /** The link asked for this entry, so the hold may end it. */
  readonly linkStarted: boolean;
}

/**
 * A link naming the computer already shown moves nothing, but still holds for
 * the render that takes it, so a rail kept alive since an earlier visit
 * remounts to read it.
 */
function useProvidersDeepLinkEntry(
  shownHostId: string | null,
): ProvidersDeepLinkEntry & { readonly release: (act: number) => void } {
  const focusHostId = useProvidersFocusStore((s) => s.focusHostId);
  const linkArmed = useProvidersFocusStore((s) => s.focusHarnessId !== null);
  const targetHostId = useProvidersFocusStore((s) => s.focusTargetHostId);
  const pendingHostId = useSettingsHostScopeStore((s) => s.pendingHostId);
  const pendingAct = useSettingsHostScopeStore((s) => s.pendingAct);
  // A later act of the person's ends the entry's claim on the pick
  // (`followPick`), and with it the hold.
  const acts = useSettingsEnvironmentPickStore((s) => s.acts);
  // An entry whose read failed for this link and that the link did not start:
  // it keeps its own failure handling, and the page shown takes the link.
  const [releasedAct, setReleasedAct] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (focusHostId === null) return;
    if (
      focusHostId !== shownHostId ||
      (pendingHostId !== null && pendingHostId !== focusHostId)
    )
      carryViewedHostIntoSettingsScope(focusHostId);
    useProvidersFocusStore.getState().clearFocusHostId();
  }, [focusHostId, shownHostId, pendingHostId]);
  const waits =
    linkArmed &&
    pendingHostId !== null &&
    pendingAct === acts &&
    releasedAct !== pendingAct &&
    (targetHostId === null || targetHostId === pendingHostId);
  return {
    holding: focusHostId !== null || waits,
    placing: waits
      ? {
          hostId: pendingHostId,
          act: pendingAct,
          linkStarted: targetHostId === pendingHostId,
        }
      : null,
    release: setReleasedAct,
  };
}

/**
 * Renders the page once the link is placed. `shownHostId` is the computer
 * whose rail the page shows, `null` on a cloud page.
 */
export function ProvidersDeepLink(props: {
  readonly shownHostId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const entry = useProvidersDeepLinkEntry(props.shownHostId);
  if (!entry.holding) return props.children;
  return entry.placing === null ? (
    <div
      className="flex-1"
      data-testid="providers-deep-link-pending"
      aria-hidden
    />
  ) : (
    <ProvidersDeepLinkPlacing
      key={entry.placing.act}
      placement={entry.placing}
      release={entry.release}
    />
  );
}

type SourceFlags = Readonly<Record<HostListSourceKey, boolean>>;
type SourceCounts = Readonly<Record<HostListSourceKey, number>>;

const NO_SEEN_SOURCES: SourceFlags = {
  directory: false,
  registry: false,
  sandboxList: false,
};

const LIST_SOURCE_KEYS: readonly HostListSourceKey[] = [
  "directory",
  "registry",
  "sandboxList",
];

function advanceSeenListSources(
  seen: SourceFlags,
  required: readonly HostListSourceKey[],
  idleErrors: readonly HostListSourceKey[],
): SourceFlags {
  let next: Record<HostListSourceKey, boolean> | null = null;
  for (const key of LIST_SOURCE_KEYS) {
    if (!seen[key] && required.includes(key) && !idleErrors.includes(key)) {
      next ??= { ...seen };
      next[key] = true;
    }
  }
  return next ?? seen;
}

function hasFreshFailedListSource(
  failedSources: readonly HostListSourceKey[],
  seenSources: SourceFlags,
  currentCounts: SourceCounts,
  initialCounts: SourceCounts,
): boolean {
  return failedSources.some(
    (key) => seenSources[key] || currentCounts[key] > initialCounts[key],
  );
}

/**
 * Resolves the entry itself rather than relying on the Settings sidebar: a
 * phone's section page mounts no host scope, so nothing else would. When a
 * read for this link fails, an entry the link started ends, so Settings shows
 * what it showed before; any other entry keeps its own failure handling and
 * only the hold ends. Either way the page shown takes the link.
 */
function ProvidersDeepLinkPlacing(props: {
  readonly placement: ProvidersDeepLinkPlacement;
  readonly release: (act: number) => void;
}): ReactNode {
  const { placement, release } = props;
  const entry = useSettingsHostEntry();
  const failed = entry.failed || entry.retryStatus !== null;
  // A failure already cached when the hold mounted may predate the link, so
  // it is read again first. Once the hold has seen the entry unfailed (a read
  // in flight or answered), a failure is a read made for this link. A new
  // membership read starts that over; losing the read keeps what was seen.
  const [observation, setObservation] = useState(() => ({
    identity: entry.refusalIdentity,
    initialRefusalCount: entry.refusalCount,
    initialSourceErrors: entry.sourceErrorCounts,
    seenSources: NO_SEEN_SOURCES,
    watching: false,
  }));
  const isListsBlocker = entry.refusalIdentity === HOST_LISTS_BLOCKER_IDENTITY;
  const seenSources = isListsBlocker
    ? advanceSeenListSources(
        observation.seenSources,
        entry.requiredListSources,
        entry.idleErrorListSources,
      )
    : observation.seenSources;
  const retainsWatching =
    entry.refusalIdentity === null &&
    observation.identity !== HOST_LISTS_BLOCKER_IDENTITY &&
    observation.watching;
  let current = observation;
  if (observation.identity !== entry.refusalIdentity) {
    current = {
      ...observation,
      identity: entry.refusalIdentity,
      initialRefusalCount: entry.refusalCount,
      seenSources,
      watching: (!isListsBlocker && !failed) || retainsWatching,
    };
  } else if (seenSources !== observation.seenSources) {
    current = { ...observation, seenSources };
  } else if (!failed && !isListsBlocker && !observation.watching) {
    current = { ...observation, watching: true };
  }
  if (current !== observation) setObservation(current);
  const shouldEnd = isListsBlocker
    ? entry.retryStatus === null &&
      hasFreshFailedListSource(
        entry.failedListSources,
        current.seenSources,
        entry.sourceErrorCounts,
        current.initialSourceErrors,
      )
    : current.watching || entry.refusalCount > current.initialRefusalCount;
  const readAgain = useEffectEvent(() => {
    entry.retryStatus?.();
    entry.retryLists?.();
    entry.retry();
  });
  const endWait = useEffectEvent(() => {
    if (placement.linkStarted)
      useSettingsHostScopeStore.getState().abandonHostEntry(placement.hostId);
    else release(placement.act);
  });
  useLayoutEffect(() => {
    if (!failed) return;
    if (shouldEnd) endWait();
    else readAgain();
  }, [failed, shouldEnd, entry.refusalIdentity]);
  return <SettingsPageLoading testId="providers-deep-link-pending" />;
}
