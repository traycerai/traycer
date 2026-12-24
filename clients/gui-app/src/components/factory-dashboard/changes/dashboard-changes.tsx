import { useMemo, type ReactNode } from "react";
import type { FactoryDashboardRequestAbout } from "@traycer/protocol/host/factory-dashboard";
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
  pickedChart,
  type DashboardFormStart,
} from "@/components/factory-dashboard/dashboard-selection";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { noticeForTab } from "@/lib/factory-dashboard/dashboard-notice";
import { dashboardRequestBlocks } from "@/lib/factory-dashboard/dashboard-request-draft";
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
}): ReactNode {
  const { compact, surface } = props;
  const { dashboard, open, selection } = surface;
  const { form } = selection;
  const [notice, dismiss] = useOpenNotice(surface);
  const onContinue = useContinueInChat(surface);
  return (
    <>
      {form === null ? null : (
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
        className="flex max-h-[45%] shrink-0 flex-col gap-3 overflow-y-auto not-empty:pt-5"
        data-testid="dashboard-changes"
        data-usage-export-exclude=""
      >
        {open.preview === null ? null : (
          <PreviewBar surface={surface} preview={open.preview} />
        )}
        {surface.canAsk ? <RequestBars surface={surface} /> : null}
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
 * Makes the request, puts it into the draft of the chosen chat and shows that
 * chat, where the person sends it.
 */
function useContinueInChat(
  surface: ChangeSurface,
): (form: DashboardFormStart, agentId: string | null) => Promise<void> {
  const { dashboard, epicId, open, selection, writes } = surface;
  const openChat = useOpenChangeChat(surface);
  return async (form, agentId) => {
    const life = selection.life.current;
    const about = requestAbout(form, open.tab.tabId);
    const request = await writes.create({
      about,
      note: selection.note.trim(),
      agentId,
    });
    if (request === null) return;
    if (selection.life.current !== life) {
      // The form was closed while the request was on its way.
      await writes.answer("cancel", request.requestId);
      return;
    }
    const blocks = dashboardRequestBlocks({
      epicId,
      request,
      label: requestLabel(about, dashboard.tabs),
    });
    if (agentId === null) appendBlocksToNewConversationDraft(epicId, blocks);
    else appendBlocksToChatDraft({ epicId, chatId: agentId }, blocks);
    selection.finish();
    openChat(agentId);
    if (form.replaces !== null)
      await writes.answer(form.replaces.action, form.replaces.requestId);
  };
}

function requestAbout(
  form: DashboardFormStart,
  openTabId: string,
): FactoryDashboardRequestAbout {
  const { about } = form;
  if (about.kind === "newTab") return about;
  const chart = pickedChart(about, openTabId);
  return chart === null
    ? { kind: "tab", tabId: openTabId }
    : { kind: "widget", tabId: chart.tabId, widgetId: chart.widgetId };
}
