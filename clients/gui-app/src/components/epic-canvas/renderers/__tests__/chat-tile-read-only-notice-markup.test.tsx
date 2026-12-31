import { cleanup, render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  queryClient,
  EPIC,
  surfaceProps,
} from "@/components/chat/composer/__tests__/chat-tile-startup-handoff-test-support";
import type { ChatReadOnlyReason } from "@/components/epic-canvas/renderers/chat-read-only-reason-context";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

/**
 * Every read-only notice other than a worker's own, pinned as markup: the
 * worker's bar has a layout of its own, and these keep theirs, text Stop
 * included.
 */

type ReasonModule =
  typeof import("@/components/epic-canvas/renderers/chat-read-only-reason-context");
type TitleKindModule =
  typeof import("@/lib/bots-in-tasks/chat-title-kind-context");
type SurfacesModule =
  typeof import("@/components/epic-canvas/renderers/chat-tile-lower-surfaces");
type TooltipModule = typeof import("@/components/ui/tooltip");
type RegistryModule = typeof import("@/lib/registries/epic-session-registry");

let ReadOnlyReason: ReasonModule["ChatReadOnlyReasonContext"];
let TitleKind: TitleKindModule["ChatTitleKindContext"];
let Surfaces: SurfacesModule["ChatLowerInteractionSurfaces"];
let TooltipProvider: TooltipModule["TooltipProvider"];
let EpicSession: RegistryModule["EpicSessionContext"];
let epic: OpenedStoreForTest;

type FallbackModule =
  typeof import("@/components/chat/fallback/fallback-state");
type ReadyModule =
  typeof import("@/lib/composer/workspace-composer-availability");
type StoreModule =
  typeof import("@/stores/epics/open-epic/test-support/open-store-for-test");

let noProviderFallback: FallbackModule["NO_PROVIDER_FALLBACK"];
let composerReady: ReadyModule["WORKSPACE_COMPOSER_READY"];
let openStore: StoreModule["openStoreForTest"];
let laneFactories: () => Parameters<
  StoreModule["openStoreForTest"]
>[0]["factories"];

// Once for the file: the shared fixture's per-case module reset would load the
// chat's surfaces again for every notice.
beforeAll(async () => {
  // The notices read more of these modules than the shared stand-ins give.
  vi.doMock("@/lib/epic-selectors", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  }));
  vi.doMock("@/hooks/use-epic-store", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  }));
  vi.doMock(
    "@/hooks/sandboxes/use-sandbox-list-query",
    async (importOriginal) => ({
      ...(await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-list-query")
      >()),
    }),
  );
  vi.doMock("@/providers/use-runner-host", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/providers/use-runner-host")>()),
    useRunnerHost: () => ({ fileDrops: {} }),
    useRunnerHostOrNull: () => null,
  }));
  vi.resetModules();
  ({ ChatLowerInteractionSurfaces: Surfaces } =
    await import("@/components/epic-canvas/renderers/chat-tile-lower-surfaces"));
  ({ ChatReadOnlyReasonContext: ReadOnlyReason } =
    await import("@/components/epic-canvas/renderers/chat-read-only-reason-context"));
  ({ ChatTitleKindContext: TitleKind } =
    await import("@/lib/bots-in-tasks/chat-title-kind-context"));
  ({ TooltipProvider } = await import("@/components/ui/tooltip"));
  ({ EpicSessionContext: EpicSession } =
    await import("@/lib/registries/epic-session-registry"));
  ({ NO_PROVIDER_FALLBACK: noProviderFallback } =
    await import("@/components/chat/fallback/fallback-state"));
  ({ WORKSPACE_COMPOSER_READY: composerReady } =
    await import("@/lib/composer/workspace-composer-availability"));
  ({ openStoreForTest: openStore } =
    await import("@/stores/epics/open-epic/test-support/open-store-for-test"));
  ({ silentLaneFactories: laneFactories } =
    await import("@/stores/epics/open-epic/test-support/lane-session-fixture"));
});

beforeEach(() => {
  epic = openStore({
    epicId: EPIC,
    userId: null,
    factories: laneFactories(),
    writeCommand: null,
  });
});

afterEach(() => {
  cleanup();
  epic.dispose();
});

interface NoticeState {
  readonly name: string;
  readonly reason: ChatReadOnlyReason | null;
  readonly kind: ChatTitleKind;
  readonly isViewer: boolean;
  readonly messageInput: boolean;
  readonly readOnlyNotice: string | null;
}

function reasonState(
  name: string,
  reason: ChatReadOnlyReason,
  kind: ChatTitleKind,
): NoticeState {
  return {
    name,
    reason,
    kind,
    isViewer: false,
    messageInput: false,
    readOnlyNotice: null,
  };
}

function viewerState(name: string, readOnlyNotice: string | null): NoticeState {
  return {
    name,
    reason: null,
    kind: "chat",
    isViewer: true,
    messageInput: true,
    readOnlyNotice,
  };
}

const STATES: ReadonlyArray<NoticeState> = [
  reasonState("a task that is moving", "task-moving", "chat"),
  reasonState("a chat being updated", "updating", "bot"),
  reasonState("an unchecked chat", "unchecked", "thread"),
  reasonState("an unchecked chat elsewhere", "unchecked-elsewhere", "bot"),
  reasonState("a set-aside chat", "set-aside", "thread"),
  reasonState("a conflicting chat", "conflict", "bot"),
  reasonState("unconfirmed access", "access-unconfirmed", "thread"),
  reasonState("unavailable access", "access-unavailable", "bot"),
  reasonState("an older computer", { hostId: "older-host" }, "bot"),
  reasonState("a worker in a moving task", "task-moving", "agent"),
  reasonState(
    "a worker on an older computer",
    { hostId: "older-host" },
    "agent",
  ),
  // The host already answers "agent" while the worker's record, and so its
  // kind, has not arrived.
  {
    name: "a closed box whose chat has no kind yet",
    reason: null,
    kind: "chat",
    isViewer: false,
    messageInput: false,
    readOnlyNotice: null,
  },
  viewerState("a viewer's chat", null),
  viewerState(
    "a viewer's chat with its own words",
    "This computer is offline.",
  ),
];

/** The bar as it stands in place of the message box, while a turn runs. */
function noticeBar(state: NoticeState): Element {
  const props = surfaceProps(true, undefined);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <EpicSession value={epic}>
          <ReadOnlyReason value={state.reason}>
            <TitleKind value={state.kind}>
              <Surfaces
                {...props}
                access={{
                  ...props.access,
                  isViewer: state.isViewer,
                  messageInput: state.messageInput,
                  readOnlyNotice: state.readOnlyNotice,
                  onRetryAccess: () => undefined,
                }}
                turn={{
                  ...props.turn,
                  activeTurnStatus: "running",
                  stopDisabled: false,
                }}
              />
            </TitleKind>
          </ReadOnlyReason>
        </EpicSession>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const bar = view.container.querySelector("[data-mobile-shell-touch-scope]");
  if (bar === null) throw new Error(`${state.name} drew no notice bar`);
  return bar;
}

describe("a read-only notice that is not a worker's own", () => {
  it.each(STATES)("keeps its markup for $name", (state) => {
    expect(noticeBar(state)).toMatchSnapshot();
  });
});
