import { useAuthStore } from "@/stores/auth/auth-store";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostNameFromLabel } from "@/lib/host/host-name";
import {
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ChevronRightIcon,
  HistoryIcon,
  InfoIcon,
  Maximize2Icon,
  Minimize2Icon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import type {
  ArtifactVersionObservationEntry,
  ArtifactVersionsRestoreResponse,
} from "@traycer/protocol/host/epic/artifact-versions";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ArtifactVersionHistoryErrorBoundary } from "@/components/epic-canvas/renderers/artifact-version-history-error-boundary";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  DiffContentFrame,
  DiffContentPrimitive,
} from "@/components/diff/diff-content-primitive";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import {
  pointerDragHandleAxisClassName,
  usePointerDragCommit,
} from "@/components/epic-canvas/canvas/use-pointer-drag-commit";
import {
  DEFAULT_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
  MAX_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
  MIN_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
  useArtifactVersionHistoryPanelStore,
  useArtifactVersionHistoryPanelWidthPx,
} from "@/stores/epics/artifact-version-history-panel-store";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useArtifactVersionHistoryAvailability } from "@/hooks/epic/use-artifact-version-history-available";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  epicNodeRefForNodeId,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import { epicMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

interface RestorePreflight {
  readonly imagesMissing: readonly string[];
  readonly threadCount: number;
  readonly currentHash: string;
}

interface OutcomeNotice {
  readonly status: "clean" | "renormalized" | "degraded";
  readonly observationId: string;
}

interface HistoryPagination {
  readonly queryUpdatedAt: number;
  readonly entries: readonly ArtifactVersionObservationEntry[];
  readonly nextCursor: string | null;
}

const RESTORE_UNAVAILABLE_COPY: Readonly<
  Record<
    Extract<ArtifactVersionsRestoreResponse, { kind: "unavailable" }>["reason"],
    string
  >
> = {
  storage_full: "The host has no room to create the new version.",
  journal_cap: "The host's recovery journal is full.",
  target_not_found: "This version is no longer in history.",
  missing_blob: "The saved body for this version is missing.",
  artifact_not_live: "This artifact is no longer live.",
  kind_mismatch: "This version belongs to a different artifact kind.",
  body_unavailable: "The artifact body is currently unavailable.",
  missing_images: "Some referenced images are missing.",
};

const PROVENANCE_LABELS: Readonly<
  Record<ArtifactVersionObservationEntry["provenance"]["kind"], string>
> = {
  agent: "Agent edit",
  user_session: "Your edit",
  multiple_agents: "Several agents",
  external: "External edit",
  system: "System capture",
  remote_merge: "Remote merge",
  restore: "Restored version",
  revive: "Restored artifact",
  delete: "Deleted",
  clobber: "Recovered overwrite",
};

const CAPTURED_AT_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const ACCESSIBLE_CAPTURED_AT_FORMATTER = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

const DAY_FORMATTER = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
});

const TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

function formatCapturedAt(value: number): string {
  return CAPTURED_AT_FORMATTER.format(value);
}

function formatCapturedTime(value: number): string {
  return TIME_FORMATTER.format(value);
}

function dayLabel(value: number): string {
  return DAY_FORMATTER.format(value);
}

type Provenance = ArtifactVersionObservationEntry["provenance"];

function UserSessionDetail(props: {
  readonly provenance: Extract<Provenance, { readonly kind: "user_session" }>;
}): ReactNode {
  const hostId = props.provenance.hostId;
  const entry = useHostDirectoryEntry(hostId ?? null);
  const detail =
    hostId === undefined
      ? "User edit"
      : `User edit · ${hostNameFromLabel(entry?.label ?? null, hostId)}`;
  return <p className="px-3 pb-3 text-ui-xs text-muted-foreground">{detail}</p>;
}

function multipleAgentsDetail(
  provenance: Extract<Provenance, { readonly kind: "multiple_agents" }>,
): string {
  if (provenance.agents.length === 0) return "Several agents";
  return provenance.agents
    .map((agent) => agent.chatTitle?.trim() || "Untitled agent")
    .join(", ");
}

function externalDetail(
  provenance: Extract<Provenance, { readonly kind: "external" }>,
): string {
  const count = provenance.attemptedAgentWrites.length;
  if (count === 0) return "External edit";
  const noun = count === 1 ? "write" : "writes";
  return `${count} attempted agent ${noun}`;
}

function deleteDetail(
  provenance: Extract<Provenance, { readonly kind: "delete" }>,
): string {
  switch (provenance.actorKind) {
    case "user_session":
      return "Deleted by a person";
    case "agent":
      return "Deleted by an agent";
    case "multiple_agents":
      return "Deleted by agents";
    default:
      return "Deleted";
  }
}

function provenanceDetailText(provenance: Provenance): string | null {
  switch (provenance.kind) {
    case "agent":
      return null;
    case "user_session":
      return null;
    case "multiple_agents":
      return multipleAgentsDetail(provenance);
    case "external":
      return externalDetail(provenance);
    case "system":
      return null;
    case "remote_merge":
      return null;
    case "restore":
      return "Restored from an earlier version.";
    case "revive":
      return "Restored after deletion.";
    case "delete":
      return deleteDetail(provenance);
    case "clobber":
      return null;
  }
}

type AgentProvenance = Extract<
  ArtifactVersionObservationEntry["provenance"],
  { readonly kind: "agent" }
>;

function AgentProvenanceDetail(props: {
  readonly provenance: AgentProvenance;
  readonly chatAccessibleName: string | undefined;
  readonly onOpenChat: (chatId: string) => void;
}): ReactNode {
  const title = props.provenance.chatTitle?.trim() || "Untitled agent";
  return (
    <p className="px-3 pb-3 text-ui-xs text-muted-foreground">
      Agent ·{" "}
      <button
        type="button"
        className="font-medium underline underline-offset-2 hover:text-foreground"
        aria-label={props.chatAccessibleName}
        onClick={() => props.onOpenChat(props.provenance.chatId)}
      >
        {title}
      </button>
    </p>
  );
}

function ObservationProvenanceDetail(props: {
  readonly provenance: Provenance;
  readonly chatAccessibleName: string | undefined;
  readonly onOpenChat: (chatId: string) => void;
  readonly phone: boolean;
}): ReactNode {
  if (props.provenance.kind === "agent") {
    return (
      <AgentProvenanceDetail
        chatAccessibleName={props.chatAccessibleName}
        provenance={props.provenance}
        onOpenChat={props.onOpenChat}
      />
    );
  }
  if (props.provenance.kind === "user_session") {
    return props.phone ? (
      <UserSessionDetail provenance={props.provenance} />
    ) : null;
  }
  const detail = provenanceDetailText(props.provenance);
  if (detail === null) return null;
  return <p className="px-3 pb-3 text-ui-xs text-muted-foreground">{detail}</p>;
}

type VersionComparison =
  | {
      readonly kind: "parent";
      readonly entry: ArtifactVersionObservationEntry;
    }
  | { readonly kind: "initial" }
  | { readonly kind: "parent_unavailable" };

function comparisonFor(
  entries: readonly ArtifactVersionObservationEntry[],
  selected: ArtifactVersionObservationEntry | null,
): VersionComparison | null {
  if (selected === null) return null;
  if (selected.parentContentHash === null) return { kind: "initial" };
  const parent = entries.find(
    (entry) =>
      entry.available && entry.contentHash === selected.parentContentHash,
  );
  return parent === undefined
    ? { kind: "parent_unavailable" }
    : { kind: "parent", entry: parent };
}

function mergeObservationPages(
  ...pages: ReadonlyArray<readonly ArtifactVersionObservationEntry[]>
): ArtifactVersionObservationEntry[] {
  const seen = new Set<string>();
  const merged: ArtifactVersionObservationEntry[] = [];
  for (const page of pages) {
    for (const entry of page) {
      if (seen.has(entry.observationId)) continue;
      seen.add(entry.observationId);
      merged.push(entry);
    }
  }
  return merged;
}

export function ArtifactVersionHistoryEntryPoint(props: {
  readonly artifactId: string;
}): ReactNode {
  return (
    <ArtifactVersionHistoryErrorBoundary>
      <ArtifactVersionHistoryEntryPointContent artifactId={props.artifactId} />
    </ArtifactVersionHistoryErrorBoundary>
  );
}

function ArtifactVersionHistoryEntryPointContent(props: {
  readonly artifactId: string;
}): ReactNode {
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  const availability = useArtifactVersionHistoryAvailability();
  const openEpicHandle = useMaybeOpenEpicHandle();
  const hostId = useTabHostId();
  const client = useTabHostClient();
  const [open, setOpen] = useState(false);

  if (availability === "hidden" || openEpicHandle === null) return null;

  if (!open || availability === "disabled") {
    return (
      <div
        inert={readOnly}
        className="pointer-events-none absolute top-2 right-2 z-10 flex items-center"
      >
        <span className="pointer-events-auto flex shrink-0 items-center rounded-md border border-border/60 bg-canvas px-0.5 shadow-sm">
          <TooltipWrapper
            label="Version history"
            side="bottom"
            sideOffset={undefined}
            align={undefined}
          >
            <Button
              variant="muted"
              size="icon-sm"
              aria-label="Version history"
              data-testid="artifact-version-history-entry"
              disabled={availability === "disabled"}
              onClick={() => setOpen(true)}
            >
              <HistoryIcon className="size-3.5" />
            </Button>
          </TooltipWrapper>
        </span>
      </div>
    );
  }

  return (
    <ArtifactVersionHistoryPanel
      artifactId={props.artifactId}
      epicId={openEpicHandle.epicId}
      hostId={hostId}
      client={client}
      openEpicHandle={openEpicHandle}
      readOnly={readOnly}
      onClose={() => setOpen(false)}
    />
  );
}

// This coordinates the restore union and both panel modes as one state machine.
// eslint-disable-next-line complexity
function ArtifactVersionHistoryPanel(props: {
  readonly readOnly: boolean;
  readonly onClose: () => void;
  readonly artifactId: string;
  readonly epicId: string;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly openEpicHandle: OpenEpicStoreHandle;
}): ReactNode {
  const tileNavigation = useEpicTileNavigation();
  const viewTabId = useEpicViewTabId();
  const supportsRestore = useHostSupportsMethod(
    props.hostId,
    "epic.artifactVersions.restore",
  );
  const supportsSettings = useHostSupportsMethod(
    props.hostId,
    "epic.artifactVersionSettings.get",
  );
  const permissionRole = useEpicPermissionRole();
  const canRestore =
    !props.readOnly && supportsRestore && isEditableRole(permissionRole);
  const [maximized, setMaximized] = useState(false);
  // A phone has no room beside the artifact, so the panel always covers the
  // tile there and shows ONE pane at a time: the list, then the version a tap
  // picked, with a back control. Desktop keeps both panes side by side.
  const phone = useIsMobileViewport();
  const [detailOpen, setDetailOpen] = useState(false);
  const covering = phone || maximized;
  const panelWidthPx = useArtifactVersionHistoryPanelWidthPx();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] =
    useState<ArtifactVersionObservationEntry | null>(null);
  const [preflight, setPreflight] = useState<RestorePreflight | null>(null);
  const [preflightRefreshing, setPreflightRefreshing] = useState(false);
  const [preflightFailed, setPreflightFailed] = useState(false);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<OutcomeNotice | null>(null);
  const [pagination, setPagination] = useState<HistoryPagination | null>(null);

  const history = useHostQuery({
    client: props.client,
    method: "epic.artifactVersions.list",
    params: {
      epicId: props.epicId,
      artifactId: props.artifactId,
      limit: 200,
    },
    cacheKeyIdentity: undefined,
    options: { enabled: !props.readOnly },
  });
  const settings = useHostQuery({
    client: props.client,
    method: "epic.artifactVersionSettings.get",
    params: {},
    cacheKeyIdentity: undefined,
    options: { enabled: !props.readOnly && supportsSettings },
  });
  const loadOlder = useHostScopedMutationForClient(props.client, {
    method: "epic.artifactVersions.list",
    mutationKey: epicMutationKeys.loadOlderArtifactVersions(),
    errorMessage: "Couldn't load older versions",
    invalidateMethods: [],
    onSuccess: (response) => {
      setPagination((current) => ({
        queryUpdatedAt: history.dataUpdatedAt,
        entries: mergeObservationPages(
          history.data?.entries ?? [],
          current?.queryUpdatedAt === history.dataUpdatedAt
            ? current.entries
            : [],
          response.entries,
        ),
        nextCursor: response.nextCursor,
      }));
    },
  });

  const currentPagination =
    pagination?.queryUpdatedAt === history.dataUpdatedAt ? pagination : null;
  const entries = mergeObservationPages(
    history.data?.entries ?? [],
    currentPagination?.entries ?? [],
  );
  const nextCursor =
    currentPagination === null
      ? (history.data?.nextCursor ?? null)
      : currentPagination.nextCursor;
  const availableEntries = entries.filter((entry) => entry.available);
  const unavailableCount = entries.length - availableEntries.length;
  const selected =
    entries.find((entry) => entry.observationId === selectedId) ??
    availableEntries.at(0) ??
    null;
  const comparison = comparisonFor(entries, selected);
  // A refresh can drop the picked version with nothing to fall back to; the
  // list is then the only pane with anything to show.
  const detailShown = phone && detailOpen && selected !== null;
  const showList = !detailShown;
  const showDetail = !phone || detailShown;
  const selectedBlob = useHostQuery({
    client: props.client,
    method: "epic.artifactVersions.getBlob",
    params: {
      epicId: props.epicId,
      artifactId: props.artifactId,
      observationId: selected?.observationId ?? "unselected",
    },
    cacheKeyIdentity:
      selected?.contentHash === undefined ? undefined : [selected.contentHash],
    options: {
      enabled: !props.readOnly && selected !== null && selected.available,
    },
  });
  const comparisonBlob = useHostQuery({
    client: props.client,
    method: "epic.artifactVersions.getBlob",
    params: {
      epicId: props.epicId,
      artifactId: props.artifactId,
      observationId:
        comparison?.kind === "parent"
          ? comparison.entry.observationId
          : "unselected",
    },
    cacheKeyIdentity:
      comparison?.kind !== "parent"
        ? undefined
        : [comparison.entry.contentHash],
    options: {
      enabled: !props.readOnly && comparison?.kind === "parent",
    },
  });

  const restore = useHostScopedMutationForClient(props.client, {
    method: "epic.artifactVersions.restore",
    mutationKey: epicMutationKeys.restoreArtifactVersion(),
    errorMessage: "Couldn't restore this version",
    invalidateMethods: [],
  });
  const queryClient = useQueryClient();

  const requestPreflight = (
    entry: ArtifactVersionObservationEntry,
    conflict: boolean,
  ): void => {
    if (!canRestore) return;
    setRestoreTarget(entry);
    setUnavailable(null);
    setPreflightFailed(false);
    setPreflightRefreshing(conflict);
    restore.mutate(
      {
        epicId: props.epicId,
        artifactId: props.artifactId,
        targetObservationId: entry.observationId,
        mode: "preflight",
      },
      {
        onSuccess: (response) => {
          setPreflightRefreshing(false);
          setPreflightFailed(false);
          if (response.kind === "preflight") {
            setPreflight(response);
            return;
          }
          if (response.kind === "unavailable") {
            setPreflight(null);
            setUnavailable(RESTORE_UNAVAILABLE_COPY[response.reason]);
          }
        },
        onError: () => {
          setPreflightRefreshing(false);
          setPreflight(null);
          setPreflightFailed(true);
          setUnavailable("Couldn't check the current artifact. Try again.");
        },
      },
    );
  };

  const executeRestore = (): void => {
    if (!canRestore || restoreTarget === null || preflight === null) return;
    restore.mutate(
      {
        epicId: props.epicId,
        artifactId: props.artifactId,
        targetObservationId: restoreTarget.observationId,
        mode: "execute",
        expectedCurrentHash: preflight.currentHash,
        bodyOnly: preflight.imagesMissing.length > 0,
      },
      {
        onSuccess: (response) => {
          if (response.kind === "conflict") {
            requestPreflight(restoreTarget, true);
            return;
          }
          if (response.kind === "unavailable") {
            setPreflightFailed(false);
            setUnavailable(RESTORE_UNAVAILABLE_COPY[response.reason]);
            return;
          }
          if (response.kind !== "outcome") return;
          setOutcome({
            status: response.status,
            observationId: response.newObservationId,
          });
          setSelectedId(response.newObservationId);
          setRestoreTarget(null);
          setPreflight(null);
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(
              props.hostId,
              "epic.artifactVersions.list",
            ),
          });
        },
      },
    );
  };

  const openProvenanceChat = (chatId: string): void => {
    if (viewTabId === null) return;
    const ref = epicNodeRefForNodeId(
      props.openEpicHandle.store.getState(),
      chatId,
      props.hostId,
    );
    if (ref === null) return;
    // A `single` gesture is what the resolver reads as a PREVIEW open, which
    // is what the provenance link always was: a peek at the originating chat.
    tileNavigation.openTile(
      tileIntent(ref, { tabId: viewTabId }, "single", "direct_ui"),
      "user",
    );
  };

  return (
    <>
      <aside
        aria-label="Version history"
        data-testid="artifact-version-history-panel"
        data-artifact-version-history-panel
        // User-adjustable width (drag the left edge), persisted across tiles;
        // the `70%` cap mirrors the handle's live-drag cap so the artifact
        // body always keeps space. Maximized covers the tile instead.
        className={cn(
          "flex min-w-0 shrink-0 flex-col border-l border-border bg-background",
          covering
            ? "absolute inset-0 z-20 w-full border-l-0"
            : "relative max-w-[70%]",
        )}
        style={covering ? undefined : { width: panelWidthPx }}
      >
        {covering ? null : <ArtifactVersionHistoryPanelResizeHandle />}
        <header
          data-mobile-shell-touch-scope={phone ? "" : undefined}
          className="flex min-w-0 shrink-0 items-center gap-2 border-b px-2 py-1.5"
        >
          <h2 className="min-w-0 flex-1 truncate px-1 text-ui-sm font-medium">
            Version history
          </h2>
          <div className="flex shrink-0 items-center gap-0.5">
            {phone ? null : (
              <TooltipWrapper
                label={maximized ? "Restore panel size" : "Maximize panel"}
                side="bottom"
                sideOffset={undefined}
                align={undefined}
              >
                <Button
                  type="button"
                  size="icon-xs"
                  variant="muted"
                  aria-label={
                    maximized ? "Restore panel size" : "Maximize panel"
                  }
                  data-testid="artifact-version-history-maximize"
                  onClick={() => setMaximized((current) => !current)}
                >
                  {maximized ? <Minimize2Icon /> : <Maximize2Icon />}
                </Button>
              </TooltipWrapper>
            )}
            <TooltipWrapper
              label="Close history"
              side="bottom"
              sideOffset={undefined}
              align={undefined}
            >
              <Button
                type="button"
                size="icon-xs"
                variant="muted"
                aria-label="Close history"
                data-testid="artifact-version-history-close"
                onClick={props.onClose}
              >
                <XIcon />
              </Button>
            </TooltipWrapper>
          </div>
        </header>

        <div
          className={cn(
            "grid min-h-0 flex-1 overflow-hidden",
            phone
              ? "grid-cols-1"
              : "grid-cols-[minmax(13rem,0.7fr)_minmax(0,1.3fr)]",
          )}
        >
          <div
            data-testid="artifact-version-history-list"
            className={cn(
              "min-h-0 overflow-x-hidden overflow-y-auto",
              !phone && "border-r",
              !showList && "hidden",
            )}
          >
            {settings.data?.settings.enabled === false ? (
              <div className="m-3 rounded-lg border border-info/30 bg-info/10 p-3 text-ui-sm">
                <p className="font-medium">
                  Version history is off — turn it on in Settings.
                </p>
                <p className="mt-1 text-muted-foreground">
                  Existing versions remain available below.
                </p>
              </div>
            ) : null}
            {history.isLoading ? (
              <p className="p-4 text-muted-foreground">Loading history…</p>
            ) : null}
            {history.isError ? (
              <div className="p-4">
                <p className="text-muted-foreground">
                  Couldn&apos;t load version history.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  disabled={props.readOnly}
                  onClick={() => {
                    if (
                      props.readOnly ||
                      showHostUpdateNeededForGesture(props.hostId)
                    )
                      return;
                    redialHostForRetry(props.hostId);
                    void history.refetch();
                  }}
                >
                  Retry
                </Button>
              </div>
            ) : null}
            {!history.isLoading && !history.isError && entries.length === 0 ? (
              <p className="p-4 text-muted-foreground">
                No versions captured yet.
              </p>
            ) : null}
            <VersionObservationList
              entries={entries}
              selectedId={selected === null ? null : selected.observationId}
              outcome={outcome}
              onSelect={(observationId) => {
                if (
                  !props.readOnly &&
                  showHostUpdateNeededForGesture(props.hostId)
                )
                  return;
                setSelectedId(observationId);
                setDetailOpen(true);
              }}
              onOpenChat={openProvenanceChat}
            />
            {nextCursor === null ? null : (
              <div className="border-t p-3">
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  disabled={props.readOnly || loadOlder.isPending}
                  onClick={() =>
                    loadOlder.mutate({
                      epicId: props.epicId,
                      artifactId: props.artifactId,
                      cursor: nextCursor,
                      limit: 200,
                    })
                  }
                >
                  Load older versions
                </Button>
              </div>
            )}
            {unavailableCount > 0 ? (
              <p className="border-t p-3 text-ui-xs text-muted-foreground">
                {unavailableCount} older{" "}
                {unavailableCount === 1 ? "version is" : "versions are"}{" "}
                unavailable from this computer.
              </p>
            ) : null}
          </div>
          {showDetail ? (
            <VersionDiffView
              artifactId={props.artifactId}
              selected={selected}
              comparisonKind={comparison?.kind ?? null}
              comparisonObservationId={
                comparison?.kind === "parent"
                  ? comparison.entry.observationId
                  : null
              }
              beforeMarkdown={
                comparison?.kind === "parent"
                  ? (comparisonBlob.data?.markdown ?? null)
                  : null
              }
              afterMarkdown={selectedBlob.data?.markdown ?? null}
              loading={
                !props.readOnly &&
                (selectedBlob.isLoading || comparisonBlob.isLoading)
              }
              failed={
                selectedBlob.isError ||
                comparisonBlob.isError ||
                (props.readOnly &&
                  selected !== null &&
                  (selectedBlob.data === undefined ||
                    (comparison?.kind === "parent" &&
                      comparisonBlob.data === undefined)))
              }
              retryDisabled={props.readOnly}
              canRestore={canRestore}
              outcome={
                outcome !== null &&
                selected !== null &&
                outcome.observationId === selected.observationId
                  ? outcome.status
                  : null
              }
              onRetry={() => {
                if (
                  props.readOnly ||
                  showHostUpdateNeededForGesture(props.hostId)
                )
                  return;
                redialHostForRetry(props.hostId);
                if (selectedBlob.isError) void selectedBlob.refetch();
                if (comparisonBlob.isError) void comparisonBlob.refetch();
              }}
              onRestore={() => {
                if (selected !== null) requestPreflight(selected, false);
              }}
              onBack={phone ? () => setDetailOpen(false) : null}
            />
          ) : null}
        </div>
      </aside>

      <RestoreVersionDialog
        target={restoreTarget}
        preflight={preflight}
        unavailable={unavailable}
        retryable={preflightFailed}
        refreshing={preflightRefreshing}
        pending={restore.isPending}
        onCancel={() => {
          setRestoreTarget(null);
          setPreflight(null);
          setPreflightFailed(false);
          setUnavailable(null);
        }}
        onRetry={() => {
          redialHostForRetry(props.hostId);
          if (restoreTarget !== null) requestPreflight(restoreTarget, false);
        }}
        onConfirm={executeRestore}
      />
    </>
  );
}

interface PanelDragState {
  readonly startWidth: number;
  readonly maxWidth: number;
  readonly panelElement: HTMLElement;
  readonly initialStyleWidth: string;
  latestWidth: number;
}

/**
 * Live drag additionally caps the panel at 70% of the tile so the artifact
 * body always keeps space; the shell's render-time `max-w-[70%]` mirrors it.
 */
const MAX_PANEL_DRAG_FRACTION = 0.7;
const KEYBOARD_RESIZE_STEP_PX = 24;

function isHistoryPanelElement(
  element: Element | null,
): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.dataset.artifactVersionHistoryPanel !== undefined
  );
}

/**
 * Width handle on the panel's LEFT edge, on the shared `usePointerDragCommit`
 * state machine - the same mechanics as the comm-graph detail panel's handle:
 * the panel is docked RIGHT, so dragging left GROWS it and the grow arrow key
 * is ArrowLeft. Per-frame direct `style.width` mutation, one store commit on
 * release, double-click resets to the default width.
 */
function ArtifactVersionHistoryPanelResizeHandle() {
  const panelWidthPx = useArtifactVersionHistoryPanelWidthPx();
  const setPanelWidthPx = useArtifactVersionHistoryPanelStore(
    (s) => s.setPanelWidthPx,
  );
  const dragRef = useRef<PanelDragState | null>(null);

  const sliderProps = usePointerDragCommit({
    axis: "horizontal",
    onDragStart: (event) => {
      const panelElement = event.currentTarget.parentElement;
      const container = panelElement?.parentElement ?? null;
      if (!isHistoryPanelElement(panelElement) || container === null) {
        return false;
      }
      const containerWidth = container.getBoundingClientRect().width;
      if (containerWidth <= 0) return false;
      const startWidth = panelElement.getBoundingClientRect().width;
      dragRef.current = {
        startWidth,
        maxWidth: Math.min(
          MAX_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
          containerWidth * MAX_PANEL_DRAG_FRACTION,
        ),
        panelElement,
        initialStyleWidth: panelElement.style.width,
        latestWidth: startWidth,
      };
      return true;
    },
    onDragFrame: (deltaPx) => {
      const drag = dragRef.current;
      if (drag === null) return;
      // Right-docked: the pointer moving LEFT (negative delta) grows the panel.
      const nextWidth = Math.min(
        drag.maxWidth,
        Math.max(
          MIN_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
          drag.startWidth - deltaPx,
        ),
      );
      drag.latestWidth = nextWidth;
      // Direct DOM mutation - zero React renders while the pointer moves.
      drag.panelElement.style.width = `${nextWidth}px`;
    },
    onDragCommit: () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag === null) return;
      setPanelWidthPx(drag.latestWidth);
    },
    onDragCancel: () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag === null) return;
      drag.panelElement.style.width = drag.initialStyleWidth;
    },
    onReset: () => {
      setPanelWidthPx(DEFAULT_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX);
    },
    onKeyNudge: (nudgeDirection) => {
      // Mirrored axis: ArrowRight (direction 1) SHRINKS a right-docked panel.
      setPanelWidthPx(panelWidthPx - nudgeDirection * KEYBOARD_RESIZE_STEP_PX);
    },
  });

  return (
    <div
      {...sliderProps}
      aria-valuenow={panelWidthPx}
      aria-valuemin={MIN_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX}
      aria-valuemax={MAX_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX}
      aria-label="Resize version history panel"
      data-testid="artifact-version-history-resize-handle"
      className={cn(
        "absolute inset-y-0 left-0 z-10 w-1.5 -translate-x-1/2 ring-offset-background focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden",
        "before:pointer-events-none before:absolute before:inset-y-0 before:left-1/2 before:w-px before:border-l before:border-transparent before:transition-colors before:content-[''] hover:before:border-ring/50 focus-visible:before:border-ring/50",
        pointerDragHandleAxisClassName("horizontal"),
      )}
    />
  );
}

function versionProvenanceLabel(
  provenance: Provenance,
  phone: boolean,
  viewerId: string | null,
): string {
  if (phone) return PROVENANCE_LABELS[provenance.kind];
  if (provenance.kind === "user_session")
    return provenance.userId === viewerId ? "You" : "Person";
  if (provenance.kind === "system") return "Autosaved";
  return PROVENANCE_LABELS[provenance.kind];
}

function phoneFormatChanged(
  phone: boolean,
  entry: ArtifactVersionObservationEntry,
  olderEntry: ArtifactVersionObservationEntry | undefined,
): boolean {
  return (
    phone &&
    olderEntry !== undefined &&
    entry.serializerVersion !== olderEntry.serializerVersion
  );
}

/**
 * The rows of the version list. On the desktop, consecutive autosaves share a
 * row, across midnight too; every other version has its own, and so does the
 * newest, whatever saved it. A version that can no longer be opened is not
 * listed, and still ends the run it was saved in unless it was an autosave.
 */
function groupVersions(
  entries: readonly ArtifactVersionObservationEntry[],
  phone: boolean,
): readonly (readonly ArtifactVersionObservationEntry[])[] {
  const groups: ArtifactVersionObservationEntry[][] = [];
  let inRun = false;
  for (const entry of entries) {
    const autosave = entry.provenance.kind === "system";
    if (!entry.available) {
      inRun = inRun && autosave;
      continue;
    }
    if (inRun && autosave) groups.at(-1)?.push(entry);
    else groups.push([entry]);
    inRun = !phone && autosave && groups.length > 1;
  }
  return groups;
}

function VersionObservationList(props: {
  readonly entries: readonly ArtifactVersionObservationEntry[];
  readonly selectedId: string | null;
  readonly outcome: OutcomeNotice | null;
  readonly onSelect: (observationId: string) => void;
  readonly onOpenChat: (chatId: string) => void;
}): ReactNode {
  const phone = useIsMobileViewport();
  // Every version of each open run, so a run stays open when a refresh or an
  // older page changes where it starts or ends.
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());
  // The version whose row has the focus, for the run that folds it away.
  const focusedId = useRef<string | null>(null);
  const groups = groupVersions(props.entries, phone);
  let shownDay: string | null = null;
  // Every row is a direct child, keyed by its version, so a row keeps its
  // element, and the focus in it, as the runs around it change.
  return groups.flatMap((group, index) => {
    const folds = group.length > 1;
    const open = group.some((entry) => openIds.has(entry.observationId));
    const rows: ReactElement[] = [];
    const startDay = (entry: ArtifactVersionObservationEntry): void => {
      const day = new Date(entry.capturedAt).toDateString();
      if (day === shownDay) return;
      shownDay = day;
      rows.push(
        <p
          key={`day-${entry.observationId}`}
          className="sticky top-0 z-1 border-b bg-background px-3 py-1.5 text-ui-xs font-medium text-muted-foreground"
        >
          {dayLabel(entry.capturedAt)}
        </p>,
      );
    };
    startDay(group[0]);
    if (folds) {
      rows.push(
        <AutosaveRunRow
          key={`run-${group[group.length - 1].observationId}`}
          run={group}
          open={open}
          selected={group.some(
            (entry) => entry.observationId === props.selectedId,
          )}
          focusedId={focusedId}
          onToggle={() => {
            setOpenIds((current) => {
              const next = new Set(current);
              for (const entry of group) {
                if (open) next.delete(entry.observationId);
                else next.add(entry.observationId);
              }
              return next;
            });
          }}
        />,
      );
    }
    for (const entry of !folds || open ? group : []) {
      startDay(entry);
      rows.push(
        <VersionObservationRow
          key={entry.observationId}
          entry={entry}
          phone={phone}
          nested={folds}
          formatChanged={phoneFormatChanged(
            phone,
            entry,
            groups.at(index + 1)?.[0],
          )}
          selected={props.selectedId === entry.observationId}
          outcome={
            props.outcome?.observationId === entry.observationId
              ? props.outcome.status
              : null
          }
          onSelect={props.onSelect}
          onFocusChange={(focused) => {
            focusedId.current = focused ? entry.observationId : null;
          }}
          onOpenChat={props.onOpenChat}
        />,
      );
    }
    return phone ? [<div key={group[0].observationId}>{rows}</div>] : rows;
  });
}

function AutosaveRunRow(props: {
  readonly run: readonly ArtifactVersionObservationEntry[];
  readonly open: boolean;
  /** Holds the version shown beside the list. */
  readonly selected: boolean;
  readonly focusedId: RefObject<string | null>;
  readonly onToggle: () => void;
}): ReactNode {
  const { focusedId, open, run } = props;
  const button = useRef<HTMLButtonElement>(null);
  // A version can join a closed run while its row has the focus, as the newest
  // one does when a newer one arrives. The focus goes to the run it is in.
  useLayoutEffect(() => {
    if (open || document.activeElement !== document.body) return;
    if (!run.some((entry) => entry.observationId === focusedId.current)) return;
    button.current?.focus({ preventScroll: true });
  }, [focusedId, open, run]);
  const { capturedAt: newest } = run[0];
  const { capturedAt: oldest } = run[run.length - 1];
  const oneDay =
    new Date(oldest).toDateString() === new Date(newest).toDateString();
  const from = oneDay ? formatCapturedTime(oldest) : formatCapturedAt(oldest);
  const to = formatCapturedTime(newest);
  const selected = props.selected && !open;
  return (
    <button
      ref={button}
      type="button"
      aria-expanded={open}
      aria-current={selected ? "true" : undefined}
      data-testid="artifact-version-autosave-run"
      onClick={props.onToggle}
      className={cn(
        "flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 border-b px-3 py-2.5 text-left transition-colors hover:bg-foreground/5",
        selected && "bg-foreground/8",
      )}
    >
      <span className="flex shrink-0 items-center gap-1.5 text-ui-sm font-medium">
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span className="whitespace-nowrap">{run.length} autosaves</span>
      </span>
      <span className="ml-auto text-right text-ui-xs text-muted-foreground tabular-nums">
        {from === to ? to : `${from} – ${to}`}
      </span>
    </button>
  );
}

function VersionObservationRow(props: {
  readonly entry: ArtifactVersionObservationEntry;
  readonly phone: boolean;
  /** One of an open run's versions. */
  readonly nested: boolean;
  readonly formatChanged: boolean;
  readonly selected: boolean;
  readonly outcome: OutcomeNotice["status"] | null;
  readonly onSelect: (observationId: string) => void;
  readonly onFocusChange: (focused: boolean) => void;
  readonly onOpenChat: (chatId: string) => void;
}): ReactNode {
  const { entry, phone, formatChanged } = props;
  const viewerId = useAuthStore((state) => state.profile?.userId ?? null);
  const provenanceLabel = versionProvenanceLabel(
    entry.provenance,
    phone,
    viewerId,
  );
  const badges: {
    text: string;
    variant: "info" | "destructive" | "success";
  }[] = [];
  if (entry.degraded) {
    badges.push({
      text: "Body only — images missing",
      variant: "destructive",
    });
  }
  switch (props.outcome) {
    case "clean":
      badges.push({ text: "Restored", variant: "success" });
      break;
    case "renormalized":
      badges.push({
        text: "re-normalized by a newer editor version — review",
        variant: "info",
      });
      break;
    case "degraded":
      badges.push({
        text: "Restored with missing image content",
        variant: "destructive",
      });
      break;
    case null:
      break;
  }
  const capturedAt = ACCESSIBLE_CAPTURED_AT_FORMATTER.format(entry.capturedAt);
  const versionName = [
    provenanceLabel,
    formatCapturedTime(entry.capturedAt),
    ...(formatChanged ? ["Saved in a different format"] : []),
    ...badges.map((badge) => badge.text),
    capturedAt,
  ].join(", ");
  const chatName =
    entry.provenance.kind === "agent"
      ? `${entry.provenance.chatTitle?.trim() || "Untitled agent"}, ${capturedAt}`
      : undefined;
  return (
    <div
      className={cn(
        "border-b border-l-2 border-l-transparent transition-colors hover:bg-foreground/5",
        props.nested && "ml-4",
        props.selected && "border-l-primary bg-foreground/8",
      )}
    >
      <button
        type="button"
        aria-label={versionName}
        aria-current={props.selected ? "true" : undefined}
        data-testid={`artifact-version-observation-${entry.observationId}`}
        onClick={() => props.onSelect(entry.observationId)}
        onFocus={() => props.onFocusChange(true)}
        onBlur={() => props.onFocusChange(false)}
        className="w-full px-3 py-2.5 text-left"
      >
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-ui-sm font-medium">{provenanceLabel}</span>
          <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
            {formatCapturedTime(entry.capturedAt)}
          </span>
        </span>
        {formatChanged ? (
          <span className="mt-1 block truncate text-ui-xs text-muted-foreground">
            Saved in a different format
          </span>
        ) : null}
        <span className="mt-1.5 flex flex-wrap gap-1 empty:hidden">
          {badges.map((badge) => (
            <Badge key={badge.text} variant={badge.variant}>
              {badge.text}
            </Badge>
          ))}
        </span>
      </button>
      <ObservationProvenanceDetail
        chatAccessibleName={chatName}
        provenance={entry.provenance}
        onOpenChat={props.onOpenChat}
        phone={phone}
      />
    </div>
  );
}

function VersionDiffView(props: {
  readonly artifactId: string;
  readonly selected: ArtifactVersionObservationEntry | null;
  readonly comparisonKind: VersionComparison["kind"] | null;
  readonly comparisonObservationId: string | null;
  readonly beforeMarkdown: string | null;
  readonly afterMarkdown: string | null;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly canRestore: boolean;
  readonly retryDisabled: boolean;
  readonly outcome: OutcomeNotice["status"] | null;
  readonly onRetry: () => void;
  readonly onRestore: () => void;
  /** Returns to the version list; `null` where the list is already beside. */
  readonly onBack: (() => void) | null;
}): ReactNode {
  const unchanged =
    props.comparisonKind === "parent" &&
    props.afterMarkdown !== null &&
    props.beforeMarkdown === props.afterMarkdown;
  const patch =
    props.afterMarkdown === null ||
    (props.comparisonKind === "parent" && props.beforeMarkdown === null) ||
    props.comparisonKind === "parent_unavailable"
      ? null
      : buildSnapshotUnifiedPatch({
          filePath: `${props.artifactId}.md`,
          beforeContent: props.beforeMarkdown ?? "",
          afterContent: props.afterMarkdown,
          ignoreWhitespace: false,
        });
  if (props.selected === null) {
    return (
      <p className="p-5 text-muted-foreground">
        Select a version to inspect it.
      </p>
    );
  }
  return (
    <div className="flex min-h-0 flex-col overflow-hidden">
      {props.outcome === "clean" ? (
        <p className="border-b border-success/30 bg-success/10 px-4 py-2 text-ui-sm text-success-foreground">
          Restored as a new version.
        </p>
      ) : null}
      {props.outcome === "renormalized" ? (
        <p className="border-b border-info/30 bg-info/10 px-4 py-2 text-ui-sm text-info-foreground">
          Restored. Content was re-normalized by a newer editor version —
          formatting may differ slightly.
        </p>
      ) : null}
      {props.outcome === "degraded" ? (
        <p className="border-b border-warning/30 bg-warning/10 px-4 py-2 text-ui-sm text-warning-foreground">
          Restored as a new version with missing image content. The new row is
          marked Body only.
        </p>
      ) : null}
      <div
        data-mobile-shell-touch-scope={props.onBack === null ? undefined : ""}
        className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2.5"
      >
        <div className="flex min-w-0 items-center gap-2">
          {props.onBack === null ? null : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Back to versions"
              data-testid="artifact-version-history-back"
              onClick={props.onBack}
            >
              <ArrowLeftIcon />
              Back
            </Button>
          )}
          <div className="min-w-0">
            <p className="text-ui-sm font-medium">
              {formatCapturedAt(props.selected.capturedAt)}
            </p>
            <p className="text-ui-xs text-muted-foreground">
              {comparisonLabel(props.comparisonKind)}
            </p>
          </div>
        </div>
        <Button
          size="sm"
          disabled={!props.canRestore}
          onClick={props.onRestore}
        >
          <RotateCcwIcon className="size-4" />
          Restore this version
        </Button>
      </div>
      <VersionDiffBody
        loading={props.loading}
        failed={props.failed}
        retryDisabled={props.retryDisabled}
        parentUnavailable={props.comparisonKind === "parent_unavailable"}
        unchanged={unchanged}
        patch={patch}
        cacheScope={`artifact-version:${props.selected.observationId}:${props.comparisonObservationId ?? "none"}`}
        onRetry={props.onRetry}
      />
    </div>
  );
}

function comparisonLabel(
  comparisonKind: VersionComparison["kind"] | null,
): string {
  switch (comparisonKind) {
    case "parent":
      return "Compared with parent version";
    case "initial":
      return "Initial version";
    case "parent_unavailable":
      return "Parent version unavailable";
    case null:
      return "Version comparison unavailable";
  }
}

function VersionDiffBody(props: {
  readonly retryDisabled: boolean;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly parentUnavailable: boolean;
  readonly unchanged: boolean;
  readonly patch: string | null;
  readonly cacheScope: string;
  readonly onRetry: () => void;
}): ReactNode {
  if (props.loading) {
    return <p className="p-4 text-muted-foreground">Loading comparison…</p>;
  }
  if (props.failed) {
    return (
      <div className="p-4">
        <p className="text-muted-foreground">
          Couldn&apos;t load this version&apos;s body.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          disabled={props.retryDisabled}
          onClick={props.onRetry}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (props.parentUnavailable) {
    return (
      <p className="p-4 text-muted-foreground">
        This version&apos;s recorded parent is not available in the loaded
        history.
      </p>
    );
  }
  if (props.patch === null) {
    return <p className="p-4 text-muted-foreground">Loading comparison…</p>;
  }
  if (props.unchanged) {
    return (
      <p className="p-4 text-muted-foreground">
        The body matches the compared version — this capture recorded a metadata
        change (title, status, or kind).
      </p>
    );
  }
  return (
    <DiffContentFrame
      sizing="fill"
      banner={null}
      scrollContainerRef={null}
      onScroll={null}
      fileIdentity={null}
    >
      <DiffContentPrimitive
        patch={props.patch}
        cacheScope={props.cacheScope}
        mode="unified"
        wordWrap
        backgrounds
        lineNumbers={false}
        indicatorStyle="bars"
        fileHeaders={false}
        isEmptyFile={false}
      />
    </DiffContentFrame>
  );
}

function RestoreVersionDialog(props: {
  readonly target: ArtifactVersionObservationEntry | null;
  readonly preflight: RestorePreflight | null;
  readonly unavailable: string | null;
  readonly retryable: boolean;
  readonly refreshing: boolean;
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  return (
    <Dialog
      open={props.target !== null}
      onOpenChange={(open) => !open && props.onCancel()}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Restore this version?</DialogTitle>
          <DialogDescription>
            It becomes a new version at the top of history. Nothing is deleted.
          </DialogDescription>
        </DialogHeader>
        {props.refreshing ? (
          <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-ui-sm">
            The artifact changed since you looked. Refreshing the checks before
            restoring…
          </div>
        ) : null}
        {props.preflight === null && props.unavailable === null ? (
          <p className="text-muted-foreground">
            Checking the current artifact…
          </p>
        ) : null}
        {props.preflight === null || props.refreshing ? null : (
          <div className="space-y-3">
            {props.preflight.threadCount > 0 ? (
              <div className="flex gap-2 rounded-lg border p-3">
                <InfoIcon className="mt-0.5 size-4 shrink-0 text-info-foreground" />
                <p>
                  {props.preflight.threadCount} anchored{" "}
                  {props.preflight.threadCount === 1 ? "comment" : "comments"}:
                  comments keep their text but may lose their place.
                </p>
              </div>
            ) : null}
            {props.preflight.imagesMissing.length > 0 ? (
              <div className="flex gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3">
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
                <div>
                  <p className="font-medium">
                    {props.preflight.imagesMissing.length} image{" "}
                    {props.preflight.imagesMissing.length === 1
                      ? "pin is"
                      : "pins are"}{" "}
                    missing.
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    You can restore the body only, or cancel.
                  </p>
                </div>
              </div>
            ) : null}
          </div>
        )}
        {props.unavailable === null ? null : (
          <div className="rounded-lg border border-warning/30 bg-warning/10 p-3">
            <p>{props.unavailable}</p>
            {props.retryable ? (
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                disabled={readOnly}
                onClick={props.onRetry}
              >
                Retry
              </Button>
            ) : null}
          </div>
        )}
        <RestoreVersionDialogFooter {...props} readOnly={readOnly} />
      </DialogContent>
    </Dialog>
  );
}

function RestoreVersionDialogFooter(props: {
  readonly readOnly: boolean;
  readonly preflight: RestorePreflight | null;
  readonly unavailable: string | null;
  readonly refreshing: boolean;
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const disabled =
    props.readOnly ||
    props.preflight === null ||
    props.unavailable !== null ||
    props.refreshing ||
    props.pending;
  const restoresBodyOnly =
    props.preflight !== null && props.preflight.imagesMissing.length > 0;

  return (
    <DialogFooter>
      <Button variant="outline" onClick={props.onCancel}>
        Cancel
      </Button>
      <Button onClick={props.onConfirm} disabled={disabled}>
        {restoresBodyOnly ? "Restore body only" : "Restore as new version"}
      </Button>
    </DialogFooter>
  );
}
