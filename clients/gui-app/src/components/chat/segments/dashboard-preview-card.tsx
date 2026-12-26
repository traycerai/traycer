import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { FactoryDashboardPreview } from "@traycer/protocol/host/factory-dashboard";
import type { DashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import {
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
  REQUEST_TARGET,
} from "@/components/chat/segments/request-look";
import {
  RequestAsk,
  RequestWhy,
  type RenderProposalRequest,
} from "@/components/chat/segments/request-shell";
import { BarButton } from "@/components/factory-dashboard/changes/change-bar";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  answerKey,
  useDashboardChangeWrites,
  type RequestAnswer,
} from "@/hooks/factory-dashboard/use-dashboard-change-writes";
import { useFactoryDashboardQuery } from "@/hooks/factory-dashboard/use-factory-dashboard-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import {
  previewCounts,
  previewOfCall,
  previewTabTitles,
} from "@/lib/factory-dashboard/dashboard-preview";
import type { HostRpcRegistry } from "@/lib/host";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  dashboardTileId,
  makeDashboardTileRef,
} from "@/stores/epics/canvas/tile-schema/dashboard-tile";

/** How a chat draws the card; `undefined` for the Detailed view's own frame. */
type RenderRequest = RenderProposalRequest | undefined;

/**
 * The preview an agent made of a dashboard change, in the chat it was asked
 * in: the same preview as on the dashboard, answered in either place.
 */
export function DashboardPreviewCard(props: {
  readonly call: DashboardPreviewCall;
  readonly renderRequest: RenderRequest;
  /** Where there is no task, no such dashboard or no word of it yet. */
  readonly fallback: ReactNode;
}): ReactNode {
  const epicId = useMaybeEpicStore((state) => state.epicId, null);
  const viewTabId = useEpicViewTabId();
  const hostId = useEpicSessionHostId();
  const client = useHostClientForHostId(hostId);
  const supported = useHostSupportsMethod(
    hostId,
    "host.factory.dashboard.request",
  );
  if (epicId === null || viewTabId === null || hostId === null || !supported)
    return props.fallback;
  return (
    <LivePreviewCard
      {...props}
      place={{ epicId, viewTabId, hostId }}
      client={client}
    />
  );
}

/** The card in a bot's conversation, one of the requests that need the person. */
export function DashboardPreviewRequest(props: {
  readonly call: DashboardPreviewCall;
  readonly renderRequest: RenderProposalRequest;
}): ReactNode {
  return (
    <DashboardPreviewCard
      {...props}
      fallback={
        props.call.by === "request" ? (
          <PreviewCardFrame
            renderRequest={props.renderRequest}
            readOnly
            ending={null}
            title="The agent answered a dashboard request"
            detail={null}
            actions={null}
          />
        ) : null
      }
    />
  );
}

interface DashboardPlace {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
}

function LivePreviewCard(props: {
  readonly call: DashboardPreviewCall;
  readonly renderRequest: RenderRequest;
  readonly fallback: ReactNode;
  readonly place: DashboardPlace;
  readonly client: HostClient<HostRpcRegistry> | null;
}): ReactNode {
  const { call, client, place, renderRequest } = props;
  const { epicId } = place;
  const query = useFactoryDashboardQuery({ client, epicId, enabled: true });
  const { data, refetch } = query;
  const agentId = useMaybeChatTranscript()?.chatId ?? null;
  const preview =
    data === undefined ? undefined : previewOfCall(data, call, agentId);
  const writes = useDashboardChangeWrites({ client, epicId });
  const canAnswer = isEditableRole(useEpicPermissionRole());
  const [answered, setAnswered] = useState<RequestAnswer | null>(null);
  const openTab = useOpenDashboardTab(place);
  const [heldAt] = useState(query.dataUpdatedAt);
  // An answer from before the call does not have its preview yet.
  const readNow = useEffectEvent(() => {
    if (preview === null) void refetch();
  });
  useEffect(() => readNow(), []);
  if (data === undefined || preview === undefined) return props.fallback;
  if (preview === null) {
    // Only a new answer says it ended: the held one may be older than the
    // request, and a read that failed leaves that one in place.
    if (query.dataUpdatedAt === heldAt) return props.fallback;
    const ending = ENDINGS[answered ?? "elsewhere"];
    return (
      <PreviewCardFrame
        renderRequest={renderRequest}
        readOnly
        ending={ending}
        title={ending.title}
        detail={null}
        actions={null}
      />
    );
  }
  const { requestId } = preview;
  const answer = (action: "keep" | "discard"): void =>
    void writes.answer(action, requestId).then((saved) => {
      if (saved) setAnswered(action);
    });
  const busy = writes.holder !== null;
  const focused = renderRequest !== undefined;
  return (
    <PreviewCardFrame
      renderRequest={renderRequest}
      readOnly={!canAnswer}
      ending={null}
      title={`Preview of ${previewTabTitles(preview, data.tabs)} is ready`}
      detail={
        preview.stale
          ? "The dashboard changed after this preview was made, so it can no longer be kept."
          : previewCounts(preview, data.tabs)
      }
      actions={
        <>
          <BarButton
            label="Open preview"
            look="default"
            className={focused ? REQUEST_PRIMARY_TARGET : undefined}
            pending={false}
            busy={false}
            onPress={() => openTab(firstTabId(preview))}
          />
          {canAnswer && !preview.stale ? (
            <BarButton
              label="Keep"
              look="outline"
              className={focused ? REQUEST_TARGET : undefined}
              pending={writes.holder === answerKey("keep", requestId)}
              busy={busy}
              onPress={() => answer("keep")}
            />
          ) : null}
          {canAnswer ? (
            <BarButton
              label="Discard"
              look="ghost"
              className={focused ? REQUEST_END_TARGET : undefined}
              pending={writes.holder === answerKey("discard", requestId)}
              busy={busy}
              onPress={() => answer("discard")}
            />
          ) : null}
        </>
      }
    />
  );
}

const DASHBOARD_REQUEST = "Dashboard request";

interface PreviewEnding {
  readonly verdict: string;
  readonly subject: string;
  readonly title: string;
}

const DISCARDED: PreviewEnding = {
  verdict: "Discarded",
  subject: "Dashboard preview",
  title: "You discarded this dashboard preview",
};

const ENDINGS: Readonly<Record<RequestAnswer | "elsewhere", PreviewEnding>> = {
  keep: {
    verdict: "Kept",
    subject: "Dashboard preview",
    title: "You kept this dashboard preview",
  },
  discard: DISCARDED,
  cancel: DISCARDED,
  // A request can also be saved at once, or end, with no preview.
  elsewhere: {
    verdict: "Closed",
    subject: DASHBOARD_REQUEST,
    title: "This dashboard request is closed",
  },
};

/** The first tab the preview touches; `null` opens the dashboard's first. */
function firstTabId(preview: FactoryDashboardPreview): string | null {
  return preview.tabs.at(0)?.tabId ?? preview.removedTabIds.at(0) ?? null;
}

function useOpenDashboardTab(
  place: DashboardPlace,
): (dashboardTabId: string | null) => void {
  const { epicId, hostId, viewTabId } = place;
  const { openTile } = useEpicTileNavigation();
  const showTileTab = useEpicCanvasStore(
    (state) => state.showDashboardTileTabInTab,
  );
  return (dashboardTabId) => {
    openTile(
      tileIntent(
        makeDashboardTileRef({ epicId, hostId, dashboardTabId }),
        { tabId: viewTabId },
        "explicit",
        "direct_ui",
      ),
      "user",
    );
    // The task's tile may be open already, on another tab.
    showTileTab(viewTabId, dashboardTileId(epicId), dashboardTabId);
  };
}

function PreviewCardFrame(props: {
  readonly renderRequest: RenderRequest;
  readonly readOnly: boolean;
  /** `null` while it waits. */
  readonly ending: PreviewEnding | null;
  readonly title: string;
  readonly detail: string | null;
  readonly actions: ReactNode;
}): ReactNode {
  if (props.renderRequest !== undefined) {
    return props.renderRequest({
      kind: "Dashboard",
      readOnly: props.readOnly,
      verdict: props.ending?.verdict ?? null,
      subject: props.ending?.subject ?? DASHBOARD_REQUEST,
      body: (
        <>
          <RequestAsk>{props.title}</RequestAsk>
          {props.detail === null ? null : (
            <RequestWhy>{props.detail}</RequestWhy>
          )}
        </>
      ),
      footer: props.actions,
    });
  }
  return (
    <div
      role="group"
      aria-label={DASHBOARD_REQUEST}
      className="flex w-full min-w-0 flex-col gap-2 rounded-lg border border-border bg-foreground/3 p-3"
      data-testid="dashboard-preview-card"
      data-find-skip=""
      data-mobile-shell-touch-scope=""
    >
      <div className="min-w-0 wrap-anywhere">
        <p className="text-ui-sm font-medium">{props.title}</p>
        {props.detail === null ? null : (
          <p className="text-ui-xs text-muted-foreground">{props.detail}</p>
        )}
      </div>
      {props.actions === null ? null : (
        <div className="flex flex-wrap items-center gap-2">{props.actions}</div>
      )}
    </div>
  );
}
