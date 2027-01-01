import {
  relayBlockedNow,
  RELAY_NETWORK_MESSAGE,
} from "@/stores/host/relay-link";
import { useCallback, useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { shallow } from "zustand/shallow";
import { isFoundTaskContext } from "@traycer/protocol/host/epic/unary-schemas";
import { useRegionGhost } from "@/components/layout-editor/use-layout-region";
import { useEpicFindTask } from "@/hooks/epic/use-epic-find-task-mutation";
import { useEpicOpenAssistant } from "@/hooks/epic/use-epic-open-assistant-mutation";
import {
  readAssistantTaskId,
  useAssistantTaskId,
} from "@/hooks/epic/use-is-assistant-task";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useOpenConnectComputer } from "@/hooks/host/use-open-connect-computer";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useHostClient } from "@/lib/host";
import { useRegionShown } from "@/lib/layout-overrides";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import { useSettingsStore } from "@/stores/settings/settings-store";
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
 * signed out or on a team's computer. An open Tracy tab keeps the row with
 * Tracy off, on a team's computer or set to Hidden: it is the only one that
 * stands for that tab.
 */
function useTracyDrawn(open: boolean): boolean {
  const assistantTaskId = useAssistantTaskId();
  const tracyOn = useSettingsStore((state) => state.tracyEnabled);
  const shown = useRegionShown("tracyTab");
  const ghost = useRegionGhost("tracyTab");
  const onTeamComputer = useHostOwnerTeamId(useEffectiveHostId()) !== null;
  if (assistantTaskId === null) return false;
  return open || (tracyOn && (shown || ghost) && !onTeamComputer);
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
 * serving the app answers with. With none serving, its tab opens only when
 * Traycer cloud finds the task, and connecting a computer is offered otherwise.
 * `onSettled` runs once the press has its answer, a failure included.
 */
export function useOpenTracy(): {
  readonly open: (onSettled: () => void) => void;
  readonly isPending: boolean;
} {
  const navigate = useNavigate();
  const client = useHostClient();
  const { mutateAsync: openAssistant, isPending: isOpening } =
    useEpicOpenAssistant(client);
  const { mutateAsync: findTask, isPending: isFinding } =
    useEpicFindTask(client);
  const openConnectComputer = useOpenConnectComputer();
  const servingHostId = useEffectiveHostId();
  const isPending = isOpening || isFinding;
  const open = useCallback(
    (onSettled: () => void): void => {
      const show = (epicId: string): void => {
        activateTabIntent(
          navigate,
          openEpicTabIntent({ epicId, focus: undefined }),
          undefined,
        );
        onSettled();
      };
      const offerComputer = (): void => {
        if (relayBlockedNow()) {
          toast.error(RELAY_NETWORK_MESSAGE);
          onSettled();
          return;
        }
        toast.error("Connect a computer to open Tracy.", {
          action: { label: "Connect a computer", onClick: openConnectComputer },
        });
        onSettled();
      };
      const assistantTaskId = readAssistantTaskId();
      if (assistantTaskId === null || isPending) return;
      const isOpen = getHeaderTabs().some(
        (tab) => tab.kind === "epic" && tab.epicId === assistantTaskId,
      );
      if (isOpen) {
        show(assistantTaskId);
        return;
      }
      if (servingHostId === null) {
        findTask({ taskIds: [assistantTaskId] }).then(({ tasks }) => {
          if (isFoundTaskContext(tasks[assistantTaskId])) show(assistantTaskId);
          else offerComputer();
        }, offerComputer);
        return;
      }
      // The mutation's own toast says a refusal.
      openAssistant({}).then(({ epicId }) => show(epicId), onSettled);
    },
    [
      findTask,
      isPending,
      navigate,
      openAssistant,
      openConnectComputer,
      servingHostId,
    ],
  );
  return { open, isPending };
}
