import { useHoldChat } from "@/hooks/chats/use-chat-lookups";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  FactoryDashboardRequest,
  FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { AgentLabel } from "@/components/factory-dashboard/changes/agent-label";
import {
  BarButton,
  ChangeBar,
} from "@/components/factory-dashboard/changes/change-bar";
import {
  useOpenChangeChat,
  type ChangeSurface,
} from "@/components/factory-dashboard/changes/use-change-surface";
import { formForRequest } from "@/components/factory-dashboard/dashboard-selection";
import { answerKey } from "@/hooks/factory-dashboard/use-dashboard-change-writes";
import {
  useDraftedRequests,
  useQueuedRequest,
} from "@/hooks/factory-dashboard/use-drafted-requests";
import { useFactoryDashboardQuery } from "@/hooks/factory-dashboard/use-factory-dashboard-query";
import { useNamedChat } from "@/hooks/chats/use-hold-task-chats";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { useEpicNodeHostId } from "@/lib/epic-selectors";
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
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import {
  useAgentActivityCoverage,
  useAttestedEpicAgentActivity,
  useEpicAgentRunStarts,
} from "@/stores/agent-activity-store";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";

/** How often a request on its way is read again, and its bar redrawn. */
const WAITING_READ_MS = 5_000;

/**
 * The person's own requests about the open tab that have no preview yet. One
 * for a new tab, or for a tab that is gone, is over every tab.
 */
export function RequestBars(props: {
  readonly surface: ChangeSurface;
}): ReactNode {
  const { surface } = props;
  const { dashboard, open } = surface;
  const drafted = useDraftedRequests(surface.epicId);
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

interface RequestBarProps {
  readonly surface: ChangeSurface;
  readonly request: FactoryDashboardRequest;
  readonly drafted: DraftedRequest | null;
}

function RequestBar(props: RequestBarProps): ReactNode {
  const { drafted, request, surface } = props;
  const { client, dashboard, epicId, selection, writes } = surface;
  const { agentId, requestId } = request;
  const phase = useRequestPhase(props);
  const openChat = useOpenChangeChat(surface);
  if (phase === null) return null;
  const busy = writes.holder !== null;
  const end = (
    <BarButton
      label={END_LABELS[phase]}
      look="ghost"
      className={undefined}
      pending={writes.holder === answerKey("cancel", requestId)}
      busy={busy}
      onPress={() => {
        if (drafted !== null)
          removeDraftedRequest(epicId, drafted, request.note);
        void writes.answer("cancel", requestId);
      }}
    />
  );
  const edit = (note: string): void =>
    selection.begin(
      formForRequest(
        request,
        note,
        requestedChartTitle(request, dashboard.tabs),
        surface.open.tab.tabId,
      ),
    );
  const chatId = drafted === null ? agentId : drafted.chatId;
  const agent = (starts: boolean): ReactNode => (
    <AgentLabel
      client={client}
      epicId={epicId}
      agentId={chatId}
      starts={starts}
    />
  );
  const opensChat =
    phase !== "failed" && (chatId !== null || phase === "unsent");
  const open = (
    <BarButton
      label="Open chat"
      look={phase === "queued" || phase === "working" ? "outline" : "default"}
      className={undefined}
      pending={false}
      busy={false}
      onPress={() => openChat(chatId)}
    />
  );
  return (
    <ChangeBar
      testId={`dashboard-request-bar-${phase}`}
      title={barTitle(phase, chatId, agent)}
      lines={
        phase === "failed"
          ? [`You asked: ${request.note}`, request.reason ?? ""]
          : [request.note]
      }
      actions={
        <>
          {end}
          {phase === "failed" ? (
            <FailedActions
              request={request}
              busy={busy}
              onEdit={() => edit(request.note)}
              onRecord={() =>
                edit(`${request.note}\nStart recording what this needs first.`)
              }
            />
          ) : null}
          {opensChat ? open : null}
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
  noPreview: "Dismiss",
  failed: "Dismiss",
};

function barTitle(
  phase: RequestPhase,
  chatId: string | null,
  agent: (starts: boolean) => ReactNode,
): ReactNode {
  switch (phase) {
    case "unsent":
      return chatId === null ? (
        "Your request is in the message to a new bot, not sent yet"
      ) : (
        <>Your request is in the chat with {agent(false)}, not sent yet</>
      );
    case "queued":
      return <>{agent(true)} starts on your change after its current work</>;
    case "waiting":
      return <>Your request waits in the queue of {agent(false)}</>;
    case "working":
      return <>{agent(true)} is working on your change</>;
    case "noPreview":
      return <>No preview from {agent(false)} yet</>;
    case "failed":
      return <>{agent(true)} could not make this change</>;
  }
}

function FailedActions(props: {
  readonly request: FactoryDashboardRequest;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onRecord: () => void;
}): ReactNode {
  const records = asksForMissingMetric(props.request.reason ?? "");
  return (
    <>
      <BarButton
        label="Edit request"
        look={records ? "outline" : "default"}
        className={undefined}
        pending={false}
        busy={props.busy}
        onPress={props.onEdit}
      />
      {records ? (
        <BarButton
          label="Start recording"
          look="default"
          className={undefined}
          pending={false}
          busy={props.busy}
          onPress={props.onRecord}
        />
      ) : null}
    </>
  );
}

/**
 * Whether the request's agent is working (`true`), known idle (`false`), or
 * out of sight (`null`). An open live chat answers before the activity plane.
 */
function useAgentWorking(
  epicId: string,
  agentId: string | null,
): boolean | null {
  useHoldChat(agentId);
  const nodeHostId = useEpicNodeHostId(agentId ?? "");
  const ownerHostId = agentId === null ? null : nodeHostId;
  const session = useExistingChatSessionHandle(
    epicId,
    agentId ?? "",
    ownerHostId,
  );
  const subscribe = useCallback(
    (onChange: () => void) =>
      session === null ? () => undefined : session.store.subscribe(onChange),
    [session],
  );
  const sessionWorking = useSyncExternalStore(subscribe, () => {
    if (session === null) return null;
    const state = session.store.getState();
    if (state.connectionStatus !== "open" || !state.snapshotLoaded) return null;
    if (chatActivityIndicator(state) !== null) return true;
    return session.servingHostId === POOL_HOST_ID ? null : false;
  });
  const activity = useAttestedEpicAgentActivity(epicId);
  const coverage = useAgentActivityCoverage(ownerHostId);
  // A request to a bot that was new when it was made may name none for good.
  if (agentId === null) return true;
  if (sessionWorking !== null) return sessionWorking;
  if (activity.working.has(agentId)) return true;
  return coverage === "covered" ? false : null;
}

/** Where the request stands, read again while its agent has it or soon will. */
function useRequestPhase(props: RequestBarProps): RequestPhase | null {
  const { drafted, request, surface } = props;
  const { client, epicId, shown } = surface;
  const { agentId } = request;
  useNamedChat(agentId, false);
  const sent = request.state === "sent";
  // One in no draft any more was sent, though the last read does not say so.
  const awaited = sent || (request.state === "draft" && drafted === null);
  const now = useNowMs(WAITING_READ_MS, sent);
  // Another person's agent: its owner has the bar.
  const own = useMaybeEpicStore(
    (state) =>
      agentId === null ||
      (Object.hasOwn(state.chats.byId, agentId) &&
        state.chats.byId[agentId].ownedByViewer),
    false,
  );
  const inQueue = useQueuedRequest(epicId, request.requestId);
  const working = useAgentWorking(epicId, agentId);
  const starts = useEpicAgentRunStarts(epicId);
  const [seen, setSeen] = useState<{
    readonly working: boolean | null;
    readonly idleSince: number | null;
  }>({ working, idleSince: null });
  if (seen.working !== working) {
    let idleSince = seen.idleSince;
    if (working === true) idleSince = null;
    else if (seen.working === true) idleSince = now;
    setSeen({ working, idleSince });
  }
  const { refetch } = useFactoryDashboardQuery({
    client,
    epicId,
    enabled: false,
  });
  const read = useEffectEvent(() => void refetch());
  useEffect(() => {
    if (!awaited || !shown) return;
    read();
    return startVisibleInterval({
      tick: read,
      intervalMs: WAITING_READ_MS,
      fireOnShow: true,
    });
  }, [awaited, shown, working]);
  if (!own && drafted === null) return null;
  return requestPhase(request, {
    inDraft: drafted !== null,
    inQueue,
    working,
    runStartedAt: agentId === null ? null : (starts.get(agentId) ?? null),
    idleSince: seen.idleSince,
    now,
  });
}
