import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TaskPanelAgentsTab } from "@/components/task-bots/task-panel/task-panel-agents-tab";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import {
  TaskPanelCanvasScreenProvider,
  useOpenTaskBots,
} from "@/components/task-bots/task-panel/use-task-bots";
import { panelTimeLabel } from "@/components/task-bots/task-panel/task-thread-state";
import { ThemeProvider } from "@/providers/theme-provider";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { cloudChatLastActiveAt } from "@/lib/chats/unified-chat-list";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { createFixtureSessionHostClient } from "./chat-tree-fixture-session";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
  ROW_QUERY_HANDLERS,
} from "./chat-tree-fixture-session";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { __setHostAgentActivityStateForTests } from "@/stores/agent-activity-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import "@/lib/theme-applier";
import "@/index.css";

const EPIC_ID = "task-panel-agents-extent-epic";
const HOST_ID = mockLocalHostEntry.hostId;
const USER_ID = "task-panel-extent-viewer";
const OWNER_ID = "task-panel-extent-owner";
const CLOUD_BOT_ID = "task-panel-extent-cloud-bot";
const CLOUD_AGENT_COUNT =
  new URLSearchParams(window.location.search).get("cloudCount") === "32"
    ? 32
    : 3_594;
const INITIAL_LABEL_COUNT = 150;
const NOW = Date.now();
const DAY_MS = 24 * 60 * 60 * 1000;
const widthOracleMode =
  new URLSearchParams(window.location.search).get("widthOracle") === "1";
const oraclePaneWidth =
  new URLSearchParams(window.location.search).get("oraclePaneWidth") === "100"
    ? "100px"
    : "64px";
const virtualOnlyMode =
  new URLSearchParams(window.location.search).get("mode") === "virtual-only";
const oracleWidthParam = new URLSearchParams(window.location.search).get(
  "oracleWidth",
);
const suppliedOracleWidth =
  oracleWidthParam === null ? Number.NaN : Number(oracleWidthParam);
const virtualOnlyOracleWidth = Number.isFinite(suppliedOracleWidth)
  ? suppliedOracleWidth
  : Number.NaN;

interface MeasurementBatch {
  readonly revision: number;
  readonly pane: "virtual" | "reference";
  readonly labels: number;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly durationMs: number;
  readonly frame: number;
}

interface ExtentFrame {
  readonly revision: number;
  readonly at: number;
  readonly virtualWidth: number;
  readonly referenceWidth: number;
}

interface FirstCloudFrame {
  readonly at: number;
  readonly paneWidth: number;
  readonly virtualWidth: number;
  readonly referenceWidth: number;
}

interface ExtentProbe {
  readonly ready: boolean;
  readonly cloudAgentCount: number;
  readonly firstFrameAt: () => number | null;
  readonly firstCloudFrame: (
    pane: "virtual" | "reference",
  ) => FirstCloudFrame | null;
  readonly distinctCloudLabelCount: () => number;
  readonly cloudTimeLabels: () => ReadonlyArray<string>;
  readonly measurementBatches: () => ReadonlyArray<MeasurementBatch>;
  readonly setAfterMeasurementBatch: (
    observer: ((batch: MeasurementBatch) => void) | null,
  ) => void;
  readonly framesForRevision: (revision: number) => ReadonlyArray<ExtentFrame>;
  readonly revisionStartedAt: (revision: number) => number | null;
  readonly revisionCommit: (
    revision: number,
  ) => { readonly at: number; readonly frame: number } | null;
  readonly currentWidths: () => readonly [number, number];
  readonly currentUiFont: () => string;
  readonly fontChange: (family: string, size: number) => number;
  readonly useCloudLabels: (count: number, firstDaysAgo: number) => number;
  readonly scrollVirtualTo: (top: number, left: number) => void;
  readonly setPanelWidth: (width: number) => void;
  readonly setVirtualHidden: (hidden: boolean) => void;
}

declare global {
  interface Window {
    __taskPanelAgentsExtent?: ExtentProbe;
  }
}

function uniqueTimes(count: number, firstDaysAgo: number): number[] {
  const timestamps: number[] = [];
  const labels = new Set<string>();
  for (let day = firstDaysAgo; labels.size < count; day += 1) {
    const at = NOW - day * DAY_MS;
    const label = panelTimeLabel(at, NOW);
    if (labels.has(label)) continue;
    labels.add(label);
    timestamps.push(at);
  }
  return timestamps;
}

function clockTimes(count: number): number[] {
  const timestamps: number[] = [];
  const labels = new Set<string>();
  for (let minute = 0; labels.size < count; minute += 1) {
    const at = NOW - minute * 60_000;
    const label = panelTimeLabel(at, NOW);
    if (labels.has(label)) continue;
    labels.add(label);
    timestamps.push(at);
  }
  return timestamps;
}

function cloudRow(
  chatId: string,
  createdAt: number,
  activityAt: number,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "teammate-owner" },
    ownerHostId: "teammate-host",
    createdAt,
    visibility: "task",
    title:
      chatId === CLOUD_BOT_ID ? "Cloud parent bot" : `Cloud agent ${chatId}`,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: activityAt,
    headSha256: null,
    publishedAt: activityAt,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

function makeCloudRows(
  timestamps: readonly number[],
): ReadonlyArray<CloudChatSummaryV13> {
  const rows: CloudChatSummaryV13[] = [
    cloudRow(CLOUD_BOT_ID, NOW - DAY_MS, NOW, { chatKind: "bot" }),
    cloudRow("task-panel-extent-cloud-thread", NOW - DAY_MS + 1, NOW, {
      chatKind: "thread",
      threadOf: CLOUD_BOT_ID,
      title: "Release notes thread",
    }),
  ];
  for (let index = 0; index < CLOUD_AGENT_COUNT; index += 1) {
    const chatId = `task-panel-extent-agent-${String(index).padStart(4, "0")}`;
    const nested = widthOracleMode
      ? index >= 417 && index <= 420
      : index > 0 && index < 421;
    const parentChatId = nested
      ? `task-panel-extent-agent-${String(index - 1).padStart(4, "0")}`
      : CLOUD_BOT_ID;
    let title = `Cloud agent ${String(index).padStart(4, "0")}`;
    if (index < 421)
      title = `Deep cloud agent ${String(index).padStart(2, "0")}`;
    if (index === 2_000)
      title =
        "A shallower cloud agent with a long title that competes for the full list's horizontal extent";
    rows.push(
      cloudRow(
        chatId,
        NOW - CLOUD_AGENT_COUNT + index,
        timestamps[index % timestamps.length],
        {
          parentChatId,
          chatKind: "agent",
          title,
        },
      ),
    );
  }
  return rows;
}

function localChat(
  id: string,
  title: string,
  parentId: string | null,
  chatKind: "bot" | "agent",
): ChatProjection {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind,
    parentId,
    createdAt: NOW,
    updatedAt: NOW,
  });
}

const LOCAL_CHATS = [
  localChat("extent-local-bot", "Local parent bot", null, "bot"),
  localChat(
    "extent-agent-idle",
    "Idle local agent",
    "extent-local-bot",
    "agent",
  ),
  localChat(
    "extent-agent-working",
    "Working local agent",
    "extent-local-bot",
    "agent",
  ),
  localChat(
    "extent-agent-set-aside",
    "Set aside local agent with a wide title and Report control",
    "extent-local-bot",
    "agent",
  ),
];

const INITIAL_CLOUD_ROWS = makeCloudRows(clockTimes(INITIAL_LABEL_COUNT));
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
let cloudRows = INITIAL_CLOUD_ROWS;
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-agents-extent",
  extra: {},
});
const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: USER_ID,
  meta: {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: USER_ID,
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: btoa(
      String.fromCharCode(...Y.encodeStateVector(new Y.Doc())),
    ),
  },
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);
SESSION.store.setState({
  chats: {
    allIds: LOCAL_CHATS.map(({ id }) => id),
    byId: Object.fromEntries(LOCAL_CHATS.map((chat) => [chat.id, chat])),
  },
  chatMigration: {
    generation: "extent-generation",
    seq: 1,
    result: {
      runId: 1,
      quiet: false,
      outcome: "done",
      reason: null,
      kindlessAreUpdating: false,
      exemptChatIds: [],
      uncheckedChatIds: [],
      setAsideChatIds: [
        { ownerUserId: OWNER_ID, chatId: "extent-agent-set-aside" },
      ],
      counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
    } satisfies ChatMigrationResult,
    lastFinished: null,
  },
});
recordNegotiatedHostMethods(HOST_ID, [
  "epic.listCloudChats",
  "epic.listChatPublicationTargets",
  "epic.listChatRecords",
]);
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: USER_ID, username: USER_ID },
});
useDesktopDialogStore.setState({ reportIssueAvailable: true });
__setHostAgentActivityStateForTests(
  HOST_ID,
  {
    [EPIC_ID]: {
      working: ["extent-agent-working"],
      turn: ["extent-agent-working"],
    },
  },
  "local",
  null,
);

const hostClient = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "task-panel-agents-extent",
  bearerToken: "task-panel-agents-extent-token",
  handlers: {
    ...ROW_QUERY_HANDLERS,
    "epic.listCloudChats": () => ({ chats: [...cloudRows] }),
    "epic.listChatPublicationTargets": () => ({ redirected: [] }),
    "epic.listChatRecords": () => ({
      kind: "snapshot",
      chats: [],
      listStamp: null,
      publicationRedirectRevision: null,
    }),
  },
});

function isCloudList(query: {
  readonly queryKey: readonly unknown[];
}): boolean {
  return hostQueryKeys.matchesMethodOnAnyHost(
    query.queryKey,
    "epic.listCloudChats",
  );
}

const measurements: MeasurementBatch[] = [];
let animationFrame = 0;
let afterMeasurementBatch: ((batch: MeasurementBatch) => void) | null = null;
const frames: ExtentFrame[] = [];
let revision = 0;
let firstFrame = Number.NaN;
const firstCloudFrames = new Map<"virtual" | "reference", FirstCloudFrame>();
const revisionStarts = new Map<number, number>([[0, performance.now()]]);
const revisionCommits = new Map<
  number,
  { readonly at: number; readonly frame: number }
>();
interface MeasuredPass {
  readonly pane: "virtual" | "reference";
  readonly revision: number;
  readonly startedAt: number;
  expected: number;
  count: number;
  readsComplete: boolean;
}
const measuredPasses = new WeakMap<HTMLDivElement, MeasuredPass>();

function measurementLayer(element: Element): HTMLDivElement | null {
  if (
    !(element instanceof HTMLDivElement) ||
    element.getAttribute("aria-hidden") !== "true" ||
    element.style.contain !== "layout style"
  )
    return null;
  const scroller = element.parentElement?.parentElement;
  const pane = scroller?.dataset.extentPane;
  return pane === "virtual" || pane === "reference" ? element : null;
}

Element.prototype.append = function (...nodes: (Node | string)[]): void {
  const layer = measurementLayer(this);
  if (
    layer !== null &&
    layer.childElementCount === 0 &&
    nodes.some((node) => node instanceof HTMLSpanElement)
  ) {
    const pane = layer.parentElement?.parentElement?.dataset.extentPane;
    if (pane === "virtual" || pane === "reference") {
      measuredPasses.set(layer, {
        pane,
        revision,
        startedAt: performance.now(),
        expected: 0,
        count: 0,
        readsComplete: false,
      });
    }
  }
  for (const node of nodes) {
    this.appendChild(
      typeof node === "string" ? this.ownerDocument.createTextNode(node) : node,
    );
  }
};

Element.prototype.remove = function (): void {
  const layer =
    this.parentElement === null ? null : measurementLayer(this.parentElement);
  const pass = layer === null ? undefined : measuredPasses.get(layer);
  const isLastMeasuredSpan =
    layer !== null &&
    pass !== undefined &&
    pass.readsComplete &&
    layer.childElementCount === 1;
  this.parentNode?.removeChild(this);
  if (isLastMeasuredSpan) {
    const finishedAt = performance.now();
    const batch: MeasurementBatch = {
      revision: pass.revision,
      pane: pass.pane,
      labels: pass.count,
      startedAt: pass.startedAt,
      finishedAt,
      durationMs: finishedAt - pass.startedAt,
      frame: animationFrame,
    };
    measurements.push(batch);
    afterMeasurementBatch?.(batch);
  }
};

const nativeGetComputedStyle = window.getComputedStyle.bind(window);
window.getComputedStyle = (element, pseudoElement) => {
  const layer =
    element instanceof HTMLSpanElement && element.parentElement !== null
      ? measurementLayer(element.parentElement)
      : null;
  const pass = layer === null ? undefined : measuredPasses.get(layer);
  if (layer !== null && pass !== undefined) {
    if (pass.expected === 0) pass.expected = layer.childElementCount;
    const result = nativeGetComputedStyle(element, pseudoElement);
    pass.count += 1;
    if (pass.count === pass.expected) pass.readsComplete = true;
    return result;
  }
  return nativeGetComputedStyle(element, pseudoElement);
};

function cloudTimeLabels(): ReadonlyArray<string> {
  return [
    ...new Set(
      cloudRows
        .filter((row) => row.chatKind === "agent")
        .map((row) => panelTimeLabel(cloudChatLastActiveAt(row), NOW)),
    ),
  ];
}

function rowScroller(variant: "virtual" | "reference"): HTMLElement {
  const scroller = document.querySelector<HTMLElement>(
    `[data-extent-pane="${variant}"]`,
  );
  if (scroller === null) throw new Error(`${variant} scroller is missing`);
  return scroller;
}

function widths(): readonly [number, number] {
  const reference = document.querySelector<HTMLElement>(
    '[data-extent-pane="reference"]',
  );
  return [
    rowScroller("virtual").scrollWidth,
    reference?.scrollWidth ?? virtualOnlyOracleWidth,
  ];
}

function sampleFrame(): void {
  animationFrame += 1;
  if (Number.isNaN(firstFrame)) firstFrame = performance.now();
  if (document.querySelector('[data-extent-pane="virtual"]') !== null) {
    const [virtualWidth, referenceWidth] = widths();
    for (const pane of ["virtual", "reference"] as const) {
      if (
        !firstCloudFrames.has(pane) &&
        document.querySelector(
          `[data-extent-pane="${pane}"] [data-testid="task-panel-cloud-agent-row"]`,
        ) !== null
      )
        firstCloudFrames.set(pane, {
          at: performance.now(),
          paneWidth: pane === "virtual" ? virtualWidth : referenceWidth,
          virtualWidth,
          referenceWidth,
        });
    }
    frames.push({
      revision,
      at: performance.now(),
      virtualWidth,
      referenceWidth,
    });
    if (frames.length > 6_000) frames.shift();
  }
  requestAnimationFrame(sampleFrame);
}
requestAnimationFrame(sampleFrame);

function Fixture(): ReactNode {
  const [liveCloudRows, setLiveCloudRows] = useState(INITIAL_CLOUD_ROWS);
  const updateLabels = useCallback(
    (count: number, firstDaysAgo: number): number => {
      const timestamps =
        firstDaysAgo < 0 ? clockTimes(count) : uniqueTimes(count, firstDaysAgo);
      cloudRows = makeCloudRows(timestamps);
      const nextRevision = ++revision;
      revisionStarts.set(nextRevision, performance.now());
      setLiveCloudRows(cloudRows);
      for (const query of queryClient
        .getQueryCache()
        .findAll({ predicate: isCloudList }))
        queryClient.setQueryData(query.queryKey, { chats: cloudRows });
      return nextRevision;
    },
    [],
  );

  useEffect(() => {
    window.__taskPanelAgentsExtent = {
      ready: true,
      cloudAgentCount: CLOUD_AGENT_COUNT,
      firstFrameAt: () => (Number.isNaN(firstFrame) ? null : firstFrame),
      firstCloudFrame: (pane) => firstCloudFrames.get(pane) ?? null,
      distinctCloudLabelCount: () => cloudTimeLabels().length,
      cloudTimeLabels,
      measurementBatches: () => measurements.slice(),
      setAfterMeasurementBatch: (observer) => {
        afterMeasurementBatch = observer;
      },
      framesForRevision: (selected) =>
        frames.filter((entry) => entry.revision === selected),
      revisionStartedAt: (selected) => revisionStarts.get(selected) ?? null,
      revisionCommit: (selected) => revisionCommits.get(selected) ?? null,
      currentWidths: widths,
      currentUiFont: () =>
        document.documentElement.style.getPropertyValue("--traycer-font-ui"),
      fontChange: (family, size) => {
        const nextRevision = ++revision;
        revisionStarts.set(nextRevision, performance.now());
        useSettingsStore.getState().setUiFontFamily(family);
        useSettingsStore.getState().setUiFontSize(size);
        return nextRevision;
      },
      useCloudLabels: updateLabels,
      scrollVirtualTo: (top, left) => {
        const scroller = rowScroller("virtual");
        scroller.scrollTop = top;
        scroller.scrollLeft = left;
      },
      setPanelWidth: (width) => {
        rowScroller("virtual").style.width = `${String(width)}px`;
        const reference = document.querySelector<HTMLElement>(
          '[data-extent-pane="reference"]',
        );
        if (reference !== null) reference.style.width = `${String(width)}px`;
      },
      setVirtualHidden: (hidden) => {
        rowScroller("virtual").style.display = hidden ? "none" : "";
      },
    };
    return () => {
      window.__taskPanelAgentsExtent = undefined;
    };
  }, [updateLabels]);

  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicSessionHostClientContext value={hostClient}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <ThemeProvider>
              <TeammateRows rows={liveCloudRows} />
            </ThemeProvider>
          </SnapshotLoadingProvider>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

function TeammateRows(props: {
  readonly rows: ReadonlyArray<CloudChatSummaryV13>;
}): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  const teammates = teammateTaskBots(props.rows, {
    statesKinds: true,
    artifactIds: [],
  });
  useLayoutEffect(() => {
    if (!revisionCommits.has(revision))
      revisionCommits.set(revision, {
        at: performance.now(),
        frame: animationFrame,
      });
  }, [props.rows]);
  return (
    <TeammateTaskBotsContext value={teammates}>
      <div className="min-h-screen bg-canvas p-4 text-canvas-foreground">
        <div
          data-extent-pane="virtual"
          className="h-[460px] w-[360px] overflow-auto px-2"
          style={widthOracleMode ? { width: oraclePaneWidth } : undefined}
        >
          <TaskPanelCanvasScreenProvider>
            <TaskPanelAgentsTab
              epicId={EPIC_ID}
              tabId="task-panel-extent-virtual"
              sessionHostId={HOST_ID}
              bots={bots}
            />
          </TaskPanelCanvasScreenProvider>
        </div>
        {!virtualOnlyMode && (
          <div
            data-extent-pane="reference"
            className="fixed left-[-12000px] top-0 h-[1000000px] w-[360px] overflow-auto px-2"
            style={{
              height: widthOracleMode ? "10000000px" : "1000000px",
              visibility: "hidden",
              width: widthOracleMode ? oraclePaneWidth : undefined,
            }}
          >
            <TaskPanelCanvasScreenProvider>
              <TaskPanelAgentsTab
                epicId={EPIC_ID}
                tabId="task-panel-extent-reference"
                sessionHostId={HOST_ID}
                bots={bots}
              />
            </TaskPanelCanvasScreenProvider>
          </div>
        )}
      </div>
    </TeammateTaskBotsContext>
  );
}

mountFixturePage(Fixture);

export { Fixture, TeammateRows };
