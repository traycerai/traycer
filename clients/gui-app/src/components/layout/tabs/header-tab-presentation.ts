import {
  useLiveChatEpicIdsForEpics,
  useLiveChatHostIdsForEpics,
} from "@/lib/registries/epic-session-registry";
import {
  chatIndicatorHostScopes,
  type ChatIndicatorHostScope,
} from "@/lib/notifications/chat-indicator-scopes";
import { useMemo } from "react";
import { shallow } from "zustand/shallow";
import { useNotificationIndicators } from "@/hooks/notifications/use-notification-indicators-query";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { displayTitle } from "@/lib/display-title";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import type { SplitSide } from "@/stores/tabs/layout";
import type { HeaderTab } from "@/stores/tabs/types";
import type { HeaderStripMember } from "@/stores/tabs/use-header-tabs";

interface HeaderTabTitle {
  readonly resolvedTabName: string;
  readonly displayName: string;
}

function tabTitleOf(
  tab: HeaderTab,
  liveEpicTitle: string | null,
): HeaderTabTitle {
  const resolvedTabName = liveEpicTitle ?? tab.name;
  return {
    resolvedTabName,
    displayName:
      tab.kind === "epic"
        ? displayTitle(resolvedTabName, "epic")
        : resolvedTabName,
  };
}

export function useHeaderTabTitle(tab: HeaderTab): HeaderTabTitle {
  return tabTitleOf(
    tab,
    useRegisteredEpicTitle(tab.kind === "epic" ? tab.epicId : null),
  );
}

/** What a split's half is called: its tab's title, or what an empty half offers. */
export function useSplitMemberLabel(member: HeaderStripMember): string {
  const tab = member.kind === "tab" ? member.tab : null;
  const liveEpicTitle = useRegisteredEpicTitle(
    tab?.kind === "epic" ? tab.epicId : null,
  );
  if (member.kind === "fillable") return splitSlotLabel(member.slot);
  return tabTitleOf(member.tab, liveEpicTitle).displayName;
}

export interface HeaderTabIndicators {
  readonly epicIds: ReadonlyArray<string>;
  readonly indicators: SurfaceNotificationIndicators;
  readonly chatEpicIds: Readonly<Record<string, string>>;
  readonly chatScopes: ReadonlyArray<ChatIndicatorHostScope>;
}

export function useHeaderTabIndicators(
  tabs: ReadonlyArray<HeaderTab>,
): HeaderTabIndicators {
  // The ids keep their identity until they or their order change: the pin
  // readings and the strip's row handlers are keyed on it, and `tabs` is
  // rebuilt by any tab's change.
  const derivedEpicIds = useMemo(
    () => tabs.flatMap((tab) => (tab.kind === "epic" ? [tab.epicId] : [])),
    [tabs],
  );
  const epicIds = useStableValue(derivedEpicIds, shallow);
  const chatEpicIds = useLiveChatEpicIdsForEpics(epicIds);
  const chatHostIds = useLiveChatHostIdsForEpics(epicIds);
  const chatIds = useMemo(() => Object.keys(chatEpicIds), [chatEpicIds]);
  const epicHostIds = useMemo(() => {
    const hostIds: Map<string, ReadonlySet<string>> = new Map();
    for (const tab of tabs) {
      if (tab.kind !== "epic" || tab.hostId === null) continue;
      const epicHostIds = hostIds.get(tab.epicId);
      hostIds.set(
        tab.epicId,
        new Set(
          epicHostIds === undefined
            ? [tab.hostId]
            : [...epicHostIds, tab.hostId],
        ),
      );
    }
    return hostIds;
  }, [tabs]);
  // Each chat is asked of its tab's host and of the host it is served from,
  // one batch per host: a worker on another computer than its task's tab is
  // answered by its own host, as the task's Bots panel reads it.
  const chatScopes = useMemo(
    () =>
      chatIndicatorHostScopes(
        chatIds.flatMap((chatId) => {
          const epicId = chatEpicIds[chatId];
          const hostIds = new Set(epicHostIds.get(epicId) ?? []);
          if (Object.hasOwn(chatHostIds, chatId)) {
            hostIds.add(chatHostIds[chatId]);
          }
          return [...hostIds].map((hostId) => ({ hostId, chatId }));
        }),
      ),
    [chatEpicIds, chatHostIds, chatIds, epicHostIds],
  );
  // The strip and its portalled preview observe the same batch/cache entry.
  // Epics are shared cloud entities, so their indicator scope is app-wide.
  const indicators = useNotificationIndicators({
    hostId: null,
    epicIds,
    chatIds: [],
    enabled: epicIds.length > 0,
  });
  return { epicIds, indicators, chatEpicIds, chatScopes };
}

export function splitSlotLabel(
  slot: Exclude<SplitSide, { readonly kind: "tab" }>,
): string {
  return slot.kind === "unavailable" ? slot.label : "Choose view";
}
