import { useCallback, useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { shallow } from "zustand/shallow";
import { useRegionGhost } from "@/components/layout-editor/use-layout-region";
import { useEpicOpenAssistant } from "@/hooks/epic/use-epic-open-assistant-mutation";
import {
  readAssistantTaskId,
  useAssistantTaskId,
} from "@/hooks/epic/use-is-assistant-task";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useHostClient } from "@/lib/host";
import { useRegionShown } from "@/lib/layout-overrides";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import { assistantTabsOf } from "@/stores/tabs/assistant-tabs";
import { useTabsStore } from "@/stores/tabs/store";
import type { HeaderTab } from "@/stores/tabs/types";
import { getHeaderTabs, useHeaderTabs } from "@/stores/tabs/use-header-tabs";

/** The row's name on every surface, whatever the task or its bot is called. */
export const TRACY_ENTRY_LABEL = "Tracy";

/** What a surface needs to draw Tracy's fixed row. */
export interface TracyEntry {
  /** The signed-in person's assistant task. */
  readonly epicId: string;
  /** Its open tab, whose sheet the top strip's tab joins; `null` while none is open. */
  readonly tab: HeaderTab | null;
  readonly isActive: boolean;
}

/**
 * Whether Tracy's row is drawn. The assistant is a person's, so there is none
 * signed out or on a team's computer. An open Tracy tab keeps the row while
 * the row is set to Hidden: it is the only one that stands for that tab.
 */
function useTracyDrawn(open: boolean): boolean {
  const assistantTaskId = useAssistantTaskId();
  const shown = useRegionShown("tracyTab");
  const ghost = useRegionGhost("tracyTab");
  const onTeamComputer = useHostOwnerTeamId(useEffectiveHostId()) !== null;
  if (assistantTaskId === null) return false;
  return open || ((shown || ghost) && !onTeamComputer);
}

/** Tracy's row, and the open tabs without the ones that row draws. */
export function useTracyStrip(): {
  /** `null` while the row is not drawn. */
  readonly entry: TracyEntry | null;
  /** The strip items the row draws, for the strip's own rows to leave out. */
  readonly itemIds: ReadonlySet<string>;
  readonly tabs: ReadonlyArray<HeaderTab>;
} {
  const layoutItems = useTabsStore((state) => state.items);
  const activeItemId = useTabsStore((state) => state.activeItemId);
  const allTabs = useHeaderTabs();
  const epicId = useAssistantTaskId();
  const own = useMemo(
    () => assistantTabsOf(layoutItems, allTabs, epicId),
    [allTabs, epicId, layoutItems],
  );
  const rest = useMemo(
    () =>
      own.tabs.length === 0
        ? allTabs
        : allTabs.filter((tab) => !own.tabs.includes(tab)),
    [allTabs, own],
  );
  const tabs = useStableValue(rest, shallow);
  const isActive = activeItemId !== null && own.itemIds.has(activeItemId);
  const drawn = useTracyDrawn(own.tabs.length > 0);
  const entry = useMemo(() => {
    if (!drawn || epicId === null) return null;
    return { epicId, tab: own.tabs.at(0) ?? null, isActive };
  }, [drawn, epicId, isActive, own]);
  return { entry, itemIds: own.itemIds, tabs };
}

/**
 * Opens the assistant task: its open tab at once, else the task the computer
 * serving the app answers with. With no computer serving, the task's own
 * screen opens and says what it needs.
 */
export function useOpenTracy(): {
  readonly open: (onOpened: () => void) => void;
  readonly isPending: boolean;
} {
  const navigate = useNavigate();
  const { mutateAsync, isPending } = useEpicOpenAssistant(useHostClient());
  const servingHostId = useEffectiveHostId();
  const open = useCallback(
    (onOpened: () => void): void => {
      const show = (epicId: string): void => {
        activateTabIntent(
          navigate,
          openEpicTabIntent({ epicId, focus: undefined }),
          undefined,
        );
        onOpened();
      };
      const assistantTaskId = readAssistantTaskId();
      if (assistantTaskId === null || isPending) return;
      const isOpen = getHeaderTabs().some(
        (tab) => tab.kind === "epic" && tab.epicId === assistantTaskId,
      );
      if (isOpen || servingHostId === null) {
        show(assistantTaskId);
        return;
      }
      mutateAsync({}).then(
        ({ epicId }) => show(epicId),
        // The mutation's own toast says it.
        () => undefined,
      );
    },
    [isPending, mutateAsync, navigate, servingHostId],
  );
  return { open, isPending };
}
