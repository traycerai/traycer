import type {
  FactoryDashboardNotice,
  FactoryDashboardPreview,
  FactoryDashboardRequest,
  FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ScrollView, StyleSheet } from "react-native";
import {
  blankForm,
  formForRequest,
  formForTab,
} from "@/components/factory-dashboard/dashboard-selection";
import {
  isCopiedLayout,
  noticeForTab,
  noticeSentence,
  undoLabel,
  undoRequestNote,
} from "@/lib/factory-dashboard/dashboard-notice";
import {
  addsTab,
  previewSentence,
} from "@/lib/factory-dashboard/dashboard-preview";
import {
  asksForMissingMetric,
  requestPhase,
  requestTabId,
  requestedChartTitle,
  type RequestPhase,
} from "@/lib/factory-dashboard/dashboard-request-state";
import {
  removeDraftedRequest,
  type DraftedRequest,
} from "@/lib/factory-dashboard/drafted-requests";
import { ownValue } from "@/lib/own-value";
import { useDashboardPreferencesStore } from "@/stores/epics/dashboard-preferences-store";
import { whileForeground } from "../../../../live/directory/foreground";
import { dashboards, useAgentName } from "../reads";
import { useOpenChat, useScopeLive, useTaskScope } from "../scope";
import { AgentWords, BarButton, ChangeBar } from "./bar";
import { useDraftedRequests } from "./drafts";
import { useQueuedRequest } from "./queue";
import type { ChangeSurface } from "./surface";
import { answerKey, undoKey } from "./writes";

/** How often the bar of a request on its way is drawn again. */
const WAITING_MS = 5_000;

/**
 * What agents are doing to the open tab: the preview, the requests on their
 * way, and the newest change nobody here asked for.
 */
export function ChangeBars({ surface }: { surface: ChangeSurface }) {
  const { open, asksBy } = surface;
  const [notice, dismiss] = useOpenNotice(surface);
  return (
    <ScrollView style={styles.bars}>
      {open.preview !== null && (
        <PreviewBar surface={surface} preview={open.preview} />
      )}
      {asksBy === "request" && <RequestBars surface={surface} />}
      {notice !== null && (
        <NoticeBar
          key={notice.changeSetId}
          surface={surface}
          notice={notice}
          onDismiss={dismiss}
        />
      )}
    </ScrollView>
  );
}

/** The open tab is a preview: what it adds and takes away, and its answer. */
function PreviewBar({
  surface,
  preview,
}: {
  surface: ChangeSurface;
  preview: FactoryDashboardPreview;
}) {
  const { asksBy, dashboard, form, open, writes } = surface;
  const { requestId, stale } = preview;
  const { tabId, title } = open.tab;
  const added = addsTab(preview, tabId);
  const busy = writes.holder !== null;
  const askAgain = (label: string, look: "outline" | "default") => (
    <BarButton
      label={label}
      look={look}
      pending={false}
      busy={busy}
      onPress={() => form.begin(formForTab(open))}
    />
  );
  const answer = (action: "keep" | "discard") => (
    <BarButton
      label={action === "keep" ? "Keep" : "Discard"}
      look={action === "keep" ? "default" : "ghost"}
      pending={writes.holder === answerKey(action, requestId)}
      busy={busy}
      onPress={() => void writes.answer(action, requestId)}
    />
  );
  return (
    <ChangeBar
      title={
        <>
          Preview from <AgentWords agentId={preview.agentId} starts={false} />
          {added && `: a new tab, ${title}`}
        </>
      }
      strong
      lines={[
        [
          previewSentence({ preview, tabs: dashboard.tabs, openTabId: tabId }),
          waitText(preview, added),
        ]
          .filter((line) => line !== null)
          .join(" "),
      ]}
      actions={
        asksBy === "request" ? (
          <>
            {answer("discard")}
            {stale ? (
              askAgain("Ask again", "default")
            ) : (
              <>
                {askAgain("Ask for a change", "outline")}
                {answer("keep")}
              </>
            )}
          </>
        ) : null
      }
    />
  );
}

function waitText(preview: FactoryDashboardPreview, added: boolean): string {
  if (preview.stale)
    return "The dashboard changed after this preview was made, so it can no longer be kept.";
  return added
    ? "The tab is not added until you keep it."
    : "Nothing is saved until you keep it.";
}

/**
 * The person's own requests about the open tab that have no preview yet. One
 * for a new tab, or for a tab that is gone, is over every tab.
 */
function RequestBars({ surface }: { surface: ChangeSurface }) {
  const { task } = useTaskScope();
  const { dashboard, open } = surface;
  const drafted = useDraftedRequests(task.id);
  return dashboard.requests
    .filter((request) => isOver(request, open.tab.tabId, dashboard.tabs))
    .map((request) => (
      <RequestBar
        key={request.requestId}
        surface={surface}
        request={request}
        drafted={drafted.get(request.requestId) ?? null}
      />
    ));
}

function isOver(
  request: FactoryDashboardRequest,
  openTabId: string,
  tabs: readonly FactoryDashboardTab[],
): boolean {
  const tabId = requestTabId(request.about);
  return (
    tabId === null ||
    tabId === openTabId ||
    !tabs.some((tab) => tab.tabId === tabId)
  );
}

function RequestBar({
  surface,
  request,
  drafted,
}: {
  surface: ChangeSurface;
  request: FactoryDashboardRequest;
  drafted: DraftedRequest | null;
}) {
  const { task } = useTaskScope();
  const { dashboard, form, open, writes } = surface;
  const { agentId, note, requestId } = request;
  const phase = useRequestPhase(request, drafted);
  const openChat = useOpenChat();
  if (phase === null) return null;
  const busy = writes.holder !== null;
  const chatId = drafted === null ? agentId : drafted.chatId;
  const edit = (words: string) =>
    form.begin(
      formForRequest(
        request,
        words,
        requestedChartTitle(request, dashboard.tabs),
        open.tab.tabId,
      ),
    );
  const records = asksForMissingMetric(request.reason ?? "");
  return (
    <ChangeBar
      title={barTitle(phase, chatId)}
      strong
      lines={
        phase === "failed"
          ? [`You asked: ${note}`, request.reason ?? ""]
          : [note]
      }
      actions={
        <>
          <BarButton
            label={END_LABELS[phase]}
            look="ghost"
            pending={writes.holder === answerKey("cancel", requestId)}
            busy={busy}
            onPress={() => {
              if (drafted !== null)
                removeDraftedRequest(task.id, drafted, note);
              void writes.answer("cancel", requestId);
            }}
          />
          {phase === "failed" && (
            <BarButton
              label="Edit request"
              look={records ? "outline" : "default"}
              pending={false}
              busy={busy}
              onPress={() => edit(note)}
            />
          )}
          {phase === "failed" && records && (
            <BarButton
              label="Start recording"
              look="default"
              pending={false}
              busy={busy}
              onPress={() =>
                edit(`${note}\nStart recording what this needs first.`)
              }
            />
          )}
          {phase !== "failed" && chatId !== null && (
            <BarButton
              label="Open chat"
              look={
                phase === "queued" || phase === "working"
                  ? "outline"
                  : "default"
              }
              pending={false}
              busy={false}
              onPress={() => openChat(chatId, null)}
            />
          )}
        </>
      }
    />
  );
}

const END_LABELS: Readonly<Record<RequestPhase, string>> = {
  unsent: "Discard",
  queued: "Cancel request",
  waiting: "Cancel request",
  working: "Cancel request",
  answered: "Dismiss",
  failed: "Dismiss",
};

function barTitle(phase: RequestPhase, chatId: string | null): ReactNode {
  const starts = <AgentWords agentId={chatId} starts />;
  const inside = <AgentWords agentId={chatId} starts={false} />;
  switch (phase) {
    case "unsent":
      return chatId === null ? (
        "Your request is in the message to a new bot, not sent yet"
      ) : (
        <>Your request is in the chat with {inside}, not sent yet</>
      );
    case "queued":
      return <>{starts} starts on your change after its current work</>;
    case "waiting":
      return <>Your request waits in the queue of {inside}</>;
    case "working":
      return <>{starts} is working on your change</>;
    case "answered":
      return <>{starts} answered in chat</>;
    case "failed":
      return <>{starts} could not make this change</>;
  }
}

/** Where the request stands, by what its agent does now. */
function useRequestPhase(
  request: FactoryDashboardRequest,
  drafted: DraftedRequest | null,
): RequestPhase | null {
  const { remote, task, active } = useTaskScope();
  const live = useScopeLive();
  const { agentId } = request;
  const sent = request.state === "sent";
  const inQueue = useQueuedRequest(task.id, request.requestId);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!sent || !active) return;
    setNow(Date.now());
    return whileForeground(() => setNow(Date.now()), WAITING_MS);
  }, [active, sent]);
  // A request to a bot that was new when it was made may name none for good.
  const working = agentId === null || live.activity.working.has(agentId);
  const [seen, setSeen] = useState<{
    readonly working: boolean;
    readonly idleSince: number | null;
  }>({ working, idleSince: null });
  if (seen.working !== working)
    setSeen({ working, idleSince: working ? null : now });
  useEffect(() => {
    // Its answer is on record about when its agent stops.
    if (sent && active) void dashboards.load(remote, { epicId: task.id });
  }, [active, remote, sent, task.id, working]);
  // Another person's agent: its owner has the bar.
  const own =
    agentId === null ||
    live.rows.some((row) => row.id === agentId && row.ownedByViewer);
  if (!own && drafted === null) return null;
  return requestPhase(request, {
    inDraft: drafted !== null,
    inQueue,
    working,
    runStartedAt:
      agentId === null ? null : (live.activity.since?.get(agentId) ?? null),
    idleSince: seen.idleSince,
    now,
  });
}

/** The one notice the open tab shows, and what puts it away for this person. */
function useOpenNotice({ dashboard, open }: ChangeSurface) {
  const { notices, tabs } = dashboard;
  const { userId } = useTaskScope().remote;
  const read = useDashboardPreferencesStore((state) =>
    ownValue(state.dismissedNotices, userId),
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
  const dismiss = () => {
    if (notice !== null) dismissNotice(userId, notice.changeSetId);
  };
  return [notice, dismiss] as const;
}

/** What changed that nobody here asked for, and the way to put it back. */
function NoticeBar({
  surface,
  notice,
  onDismiss,
}: {
  surface: ChangeSurface;
  notice: FactoryDashboardNotice;
  onDismiss: () => void;
}) {
  const { asksBy, form, open, writes } = surface;
  const { task } = useTaskScope();
  const { agentId } = notice.actor;
  const name = useAgentName(task.id, agentId);
  const { tabId } = open.tab;
  const busy = writes.holder !== null;
  return (
    <ChangeBar
      title={
        <>
          {isCopiedLayout(notice) ? (
            "A layout was copied here from another task."
          ) : (
            <>
              <AgentWords agentId={agentId} starts />{" "}
              {noticeSentence(notice, tabId)}
            </>
          )}
          {!notice.undoable &&
            " The dashboard changed since, so this can no longer be undone."}
        </>
      }
      strong={false}
      lines={NO_LINES}
      actions={
        <>
          <BarButton
            label="Dismiss"
            look="ghost"
            pending={false}
            busy={false}
            onPress={onDismiss}
          />
          {asksBy === "request" &&
            (notice.undoable ? (
              <BarButton
                label={undoLabel(notice)}
                look="outline"
                pending={writes.holder === undoKey(notice.changeSetId)}
                busy={busy}
                onPress={() => void writes.undo(notice.changeSetId)}
              />
            ) : (
              <BarButton
                label="Ask an agent"
                look="outline"
                pending={false}
                busy={busy}
                onPress={() =>
                  form.begin({
                    ...blankForm({ kind: "tab" }),
                    note: undoRequestNote(notice, name, tabId),
                    agentId,
                  })
                }
              />
            ))}
        </>
      }
    />
  );
}

const NO_LINES: readonly string[] = [];

const styles = StyleSheet.create({
  // Never so tall that the charts under it have no room.
  bars: { flexGrow: 0, flexShrink: 0, maxHeight: "45%" },
});
