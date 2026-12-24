import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { FactoryDashboardPreview } from "@traycer/protocol/host/factory-dashboard";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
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
  previewTabTitles,
} from "@/lib/factory-dashboard/dashboard-preview";
import type { HostRpcRegistry } from "@/lib/host";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  dashboardTileId,
  makeDashboardTileRef,
} from "@/stores/epics/canvas/tile-schema/dashboard-tile";

/**
 * The preview an agent made of a dashboard request, in the chat it was asked
 * in: the same preview as on the dashboard, answered in either place.
 */
export function DashboardPreviewCard(props: {
  readonly requestId: string;
  /** The ordinary row, where there is no task or no such dashboard. */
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

interface DashboardPlace {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
}

function LivePreviewCard(props: {
  readonly requestId: string;
  readonly fallback: ReactNode;
  readonly place: DashboardPlace;
  readonly client: HostClient<HostRpcRegistry> | null;
}): ReactNode {
  const { client, place, requestId } = props;
  const { epicId } = place;
  const query = useFactoryDashboardQuery({ client, epicId, enabled: true });
  const { data, refetch } = query;
  const preview =
    data?.previews.find((entry) => entry.requestId === requestId) ?? null;
  const writes = useDashboardChangeWrites({ client, epicId });
  const canAnswer = isEditableRole(useEpicPermissionRole());
  const [answered, setAnswered] = useState<RequestAnswer | null>(null);
  const openTab = useOpenDashboardTab(place);
  // An answer from before the call does not have its preview yet.
  const readNow = useEffectEvent(() => {
    if (preview === null) void refetch();
  });
  useEffect(() => readNow(), []);
  if (data === undefined) return props.fallback;
  if (preview === null) {
    if (!query.isFetchedAfterMount) return props.fallback;
    return (
      <PreviewCardFrame
        title={ENDED_TITLES[answered ?? "elsewhere"]}
        detail={null}
        actions={null}
      />
    );
  }
  const answer = (action: "keep" | "discard"): void =>
    void writes.answer(action, requestId).then((saved) => {
      if (saved) setAnswered(action);
    });
  const busy = writes.holder !== null;
  return (
    <PreviewCardFrame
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
            pending={false}
            busy={false}
            onPress={() => openTab(firstTabId(preview))}
          />
          {canAnswer && !preview.stale ? (
            <BarButton
              label="Keep"
              look="outline"
              pending={writes.holder === answerKey("keep", requestId)}
              busy={busy}
              onPress={() => answer("keep")}
            />
          ) : null}
          {canAnswer ? (
            <BarButton
              label="Discard"
              look="ghost"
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

const ENDED_TITLES: Readonly<Record<RequestAnswer | "elsewhere", string>> = {
  keep: "You kept this dashboard preview",
  discard: "You discarded this dashboard preview",
  cancel: "You discarded this dashboard preview",
  elsewhere: "This dashboard preview is no longer waiting",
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
    if (dashboardTabId !== null)
      showTileTab(viewTabId, dashboardTileId(epicId), dashboardTabId);
  };
}

function PreviewCardFrame(props: {
  readonly title: string;
  readonly detail: string | null;
  readonly actions: ReactNode;
}): ReactNode {
  return (
    <div
      role="group"
      aria-label="Dashboard preview"
      className="flex w-full min-w-0 flex-col gap-2 rounded-lg border border-border bg-foreground/3 p-3"
      data-testid="dashboard-preview-card"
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
