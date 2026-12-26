import { useMemo, type ReactNode, type RefObject } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  FactoryDashboardRequestAbout,
  FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import {
  appendBlocksToChatDraft,
  appendBlocksToNewConversationDraft,
} from "@/components/chat/quote/append-quote-to-draft";
import { ChangeForm } from "@/components/factory-dashboard/changes/change-form";
import { ChangeNotice } from "@/components/factory-dashboard/changes/change-notice";
import { PreviewBar } from "@/components/factory-dashboard/changes/preview-bar";
import { RequestBars } from "@/components/factory-dashboard/changes/request-bars";
import {
  useOpenChangeChat,
  type ChangeSurface,
} from "@/components/factory-dashboard/changes/use-change-surface";
import {
  copiedTab,
  pickedChart,
  replacedRequest,
  type DashboardFormStart,
} from "@/components/factory-dashboard/dashboard-selection";
import { useKeepFocus } from "@/components/factory-dashboard/use-keep-focus";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { noticeForTab } from "@/lib/factory-dashboard/dashboard-notice";
import type { DashboardRowTab } from "@/lib/factory-dashboard/dashboard-preview";
import {
  dashboardNoteBlocks,
  dashboardRequestBlocks,
} from "@/lib/factory-dashboard/dashboard-request-draft";
import { requestLabel } from "@/lib/factory-dashboard/dashboard-request-state";
import { ownValue } from "@/lib/own-value";
import { useDashboardPreferencesStore } from "@/stores/epics/dashboard-preferences-store";

/**
 * What agents are doing to the open tab, between the tab row and its charts:
 * the form, the preview, the requests on their way, and the newest change
 * nobody asked for.
 */
export function DashboardChanges(props: {
  readonly surface: ChangeSurface;
  readonly compact: boolean;
  /** The dashboard, whose open tab takes the focus a bar leaves behind. */
  readonly root: RefObject<HTMLElement | null>;
}): ReactNode {
  const { compact, root, surface } = props;
  const { dashboard, open, selection } = surface;
  const { form } = selection;
  const [notice, dismiss] = useOpenNotice(surface);
  const onContinue = useContinueInChat(surface);
  const keepFocus = useKeepFocus(root);
  return (
    <>
      {form === null || surface.asksBy === null ? null : (
        <ChangeForm
          epicId={surface.epicId}
          viewTabId={surface.viewTabId}
          form={form}
          selection={selection}
          open={open}
          tabs={dashboard.tabs}
          notices={dashboard.notices}
          compact={compact}
          pending={surface.writes.holder === "create"}
          onContinue={(agentId) => void onContinue(form, agentId)}
        />
      )}
      {/* Said aloud as it changes. Always here, for a reader says only what
          appears in a region it knows. */}
      <div
        aria-live="polite"
        onFocus={keepFocus.onFocus}
        onBlur={keepFocus.onBlur}
        className="flex max-h-[45%] shrink-0 flex-col gap-3 overflow-y-auto not-empty:pt-5"
        data-testid="dashboard-changes"
        data-usage-export-exclude=""
      >
        {open.preview === null ? null : (
          <PreviewBar surface={surface} preview={open.preview} />
        )}
        {surface.asksBy === "request" ? (
          <RequestBars surface={surface} />
        ) : null}
        {notice === null ? null : (
          <ChangeNotice
            key={notice.changeSetId}
            surface={surface}
            notice={notice}
            onDismiss={dismiss}
          />
        )}
      </div>
    </>
  );
}

/** The one notice the open tab shows, and what puts it away for this person. */
function useOpenNotice(surface: ChangeSurface) {
  const { dashboard, open } = surface;
  const { notices, tabs } = dashboard;
  const viewerId = useCloudChatViewerId();
  const read = useDashboardPreferencesStore((state) =>
    ownValue(state.dismissedNotices, viewerId),
  );
  const dismissNotice = useDashboardPreferencesStore(
    (state) => state.dismissNotice,
  );
  const notice = useMemo(
    () =>
      noticeForTab({
        notices,
        dismissed: new Set(read),
        tabIds: tabs.map((tab) => tab.tabId),
        openTabId: open.tab.tabId,
      }),
    [notices, open.tab.tabId, read, tabs],
  );
  const dismiss = (): void => {
    if (notice !== null) dismissNotice(viewerId, notice.changeSetId);
  };
  return [notice, dismiss] as const;
}

/**
 * Puts what is asked into the draft of the chosen chat and shows that chat,
 * where the person sends it. A computer that keeps requests makes one first,
 * and the draft carries it.
 */
function useContinueInChat(
  surface: ChangeSurface,
): (form: DashboardFormStart, agentId: string | null) => Promise<void> {
  const { dashboard, epicId, open, selection, writes } = surface;
  const openChat = useOpenChangeChat(surface);
  const handOver = (
    agentId: string | null,
    blocks: readonly JsonContent[],
  ): void => {
    if (agentId === null) appendBlocksToNewConversationDraft(epicId, blocks);
    else appendBlocksToChatDraft({ epicId, chatId: agentId }, blocks);
    selection.finish();
    openChat(agentId);
  };
  return async (form, agentId) => {
    const note = selection.note.trim();
    const openTabId = open.tab.tabId;
    if (surface.asksBy === "draft") {
      const chart = pickedChart(form.about, openTabId);
      const { windowDays } = surface;
      handOver(agentId, dashboardNoteBlocks({ chart, windowDays, note }));
      return;
    }
    const life = selection.life.current;
    const about = requestAbout(form, open, dashboard.tabs);
    const request = await writes.create({ about, note, agentId });
    if (request === null) return;
    if (selection.life.current !== life) {
      // The form was closed while the request was on its way.
      await writes.answer("cancel", request.requestId);
      return;
    }
    handOver(
      agentId,
      dashboardRequestBlocks({
        epicId,
        request,
        label: requestLabel(about, dashboard.tabs),
      }),
    );
    const replaced = replacedRequest(form, open);
    if (replaced !== null)
      await writes.answer(replaced.action, replaced.requestId);
  };
}

function requestAbout(
  form: DashboardFormStart,
  open: DashboardRowTab,
  tabs: readonly FactoryDashboardTab[],
): FactoryDashboardRequestAbout {
  const { about } = form;
  if (about.kind === "newTab")
    return {
      kind: "newTab",
      copyOf: copiedTab(tabs, about.copyOf)?.tabId ?? null,
    };
  if (!open.saved) return { kind: "newTab", copyOf: null };
  const { tabId } = open.tab;
  const chart = pickedChart(about, tabId);
  return chart === null
    ? { kind: "tab", tabId }
    : { kind: "widget", tabId: chart.tabId, widgetId: chart.widgetId };
}
