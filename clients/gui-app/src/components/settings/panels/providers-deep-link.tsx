import { useLayoutEffect, type ReactNode } from "react";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { useSettingsHostEntry } from "@/components/settings/host-scope/use-settings-host-entry";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

/**
 * A Providers deep link that names a computer (a chat banner's Sign in, the
 * model picker's account link) belongs to that computer's own configuration.
 * Settings first moves its Environment pick there through the Settings host
 * entry, as choosing it in the Environment dropdown would, and only the page
 * that results takes the rest of the link: that computer's rail, or the cloud
 * page's provider rail (`TeamProviders`), which spends it.
 */
interface ProvidersDeepLinkEntry {
  /** Nothing on the page may mount: a rail mounted now spends the link. */
  readonly holding: boolean;
  /** The computer whose Settings host entry the hold waits on. */
  readonly placingHostId: string | null;
}

/**
 * A link naming the computer already shown moves nothing, but still holds for
 * the render that takes it, so a rail kept alive since an earlier visit
 * remounts to read it.
 */
function useProvidersDeepLinkEntry(
  shownHostId: string | null,
): ProvidersDeepLinkEntry {
  const focusHostId = useProvidersFocusStore((s) => s.focusHostId);
  const targetHostId = useProvidersFocusStore((s) => s.focusTargetHostId);
  const entryAct = useSettingsHostScopeStore((s) =>
    s.pendingHostId !== null && s.pendingHostId === targetHostId
      ? s.pendingAct
      : null,
  );
  // A later act of the person's ends the entry's claim on the pick
  // (`followPick`), and with it the hold.
  const acts = useSettingsEnvironmentPickStore((s) => s.acts);
  useLayoutEffect(() => {
    if (focusHostId === null) return;
    if (focusHostId !== shownHostId)
      carryViewedHostIntoSettingsScope(focusHostId);
    useProvidersFocusStore.getState().clearFocusHostId();
  }, [focusHostId, shownHostId]);
  const placing = entryAct === acts;
  return {
    holding: focusHostId !== null || placing,
    placingHostId: placing ? targetHostId : null,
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
  return entry.holding ? (
    <ProvidersDeepLinkHold hostId={entry.placingHostId} />
  ) : (
    props.children
  );
}

function ProvidersDeepLinkHold(props: {
  readonly hostId: string | null;
}): ReactNode {
  return props.hostId === null ? (
    <div
      className="flex-1"
      data-testid="providers-deep-link-pending"
      aria-hidden
    />
  ) : (
    <ProvidersDeepLinkPlacing hostId={props.hostId} />
  );
}

/**
 * Resolves the entry itself rather than relying on the Settings sidebar: a
 * phone's section page mounts no host scope, so nothing else would. A failed
 * read ends the entry, so the page shows what it showed before.
 */
function ProvidersDeepLinkPlacing(props: {
  readonly hostId: string;
}): ReactNode {
  const { hostId } = props;
  const entry = useSettingsHostEntry();
  const failed = entry.failed || entry.retryStatus !== null;
  useLayoutEffect(() => {
    if (failed) useSettingsHostScopeStore.getState().abandonHostEntry(hostId);
  }, [failed, hostId]);
  return (
    <div className="flex-1" data-testid="providers-deep-link-pending">
      <MutedAgentSpinner />
    </div>
  );
}
