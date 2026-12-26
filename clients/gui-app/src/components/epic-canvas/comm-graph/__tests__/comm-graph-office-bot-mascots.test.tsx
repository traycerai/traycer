const registerFindAdapterMock = vi.hoisted(() =>
  vi.fn<(adapter: TileFindAdapter) => void>(),
);

vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: registerFindAdapterMock,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
}));

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: "dark" as const,
    themePreset: "default",
  }),
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  const activityTiers = new Map();
  return {
    ...actual,
    useEpicAgentActivityTiers: () => activityTiers,
    useEpicNodeHostId: () => "host-1",
    useEpicNodeOwnerKind: () => "chat",
  };
});

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable" }),
}));

vi.mock("@/components/epic-canvas/sidebar/agent-hover-tooltip", () => ({
  AgentHoverTooltip: (props: { readonly trigger: ReactNode }) => props.trigger,
}));

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { CommGraphOfficeCanvas } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  warmTask,
  watchStoreListeners,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import * as OfficePixelArt from "@/lib/comm-graph/office/office-pixel-art";
import type { OfficeSpriteRef } from "@/lib/comm-graph/office/office-types";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatMascot } from "@/lib/task-bots/mascot-mark";
import type { CommGraphTileViewState } from "@/stores/epics/canvas/types";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import type { TileFindAdapter } from "@/stores/tile-find";
import { commGraphForeignEndAmong } from "@/lib/comm-graph/comm-graph-model";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";

const EPIC_ID = "epic-office-bot-mascots";
const HOST_ID = "host-1";
const BOT_ID = "bot-1";
const THREAD_ID = "thread-1";
const WORKER_ID = "worker-1";
const MISMATCH_BOT_ID = "bot-other-host";

const SAVED_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#6aa7f5",
  eyewear: "glasses",
  accessory: "sprout",
};

const UPDATED_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "ghost" },
  color: "#63c58e",
  eyewear: "visor",
  accessory: "halo",
};

const OFFICE_VIEW: CommGraphTileViewState = {
  x: 0,
  y: 0,
  zoom: 1.8,
  mode: "office",
  officeView: "floor",
  officeAutoView: null,
  officeAutoGeneration: null,
  officeCameraView: "floor",
  officeCamera: null,
};

type ObserverEntryLike = { readonly isIntersecting: boolean };
type ObserverCallback = (entries: ReadonlyArray<ObserverEntryLike>) => void;
let activeObserverCallbacks: Array<ObserverCallback> = [];

class ControllableIntersectionObserver {
  private readonly callback: ObserverCallback;
  constructor(callback: ObserverCallback) {
    this.callback = callback;
    activeObserverCallbacks.push(callback);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    activeObserverCallbacks = activeObserverCallbacks.filter(
      (registered) => registered !== this.callback,
    );
  }
  takeRecords(): ReadonlyArray<ObserverEntryLike> {
    return [];
  }
}

function setIntersecting(value: boolean): void {
  act(() => {
    for (const callback of activeObserverCallbacks) {
      callback([{ isIntersecting: value }]);
    }
  });
}

function noop2dContext(): unknown {
  const backing: Record<string, unknown> = {};
  return new Proxy(backing, {
    get(_target, prop) {
      if (typeof prop === "symbol") return undefined;
      if (prop === "measureText") {
        return (text: string) => ({ width: text.length * 6 });
      }
      if (prop === "createImageData") {
        return (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height,
        });
      }
      if (prop === "canvas") return document.createElement("canvas");
      if (prop in backing) return backing[prop];
      return () => undefined;
    },
    set(_target, prop, value) {
      if (typeof prop === "string") backing[prop] = value;
      return true;
    },
  });
}

function stubGetContext(factory: () => unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "getContext",
  );
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: factory,
  });
  return () => {
    if (original === undefined) {
      Reflect.deleteProperty(HTMLCanvasElement.prototype, "getContext");
      return;
    }
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", original);
  };
}

function installCanvasRuntime(): {
  step: () => void;
  restore: () => void;
} {
  const context = noop2dContext();
  const restoreGetContext = stubGetContext(() => context);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 1040, 700),
  );
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextId += 1;
    callbacks.set(nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  let now = performance.now();
  return {
    step: () => {
      act(() => {
        now += 100;
        const pending = [...callbacks.values()];
        callbacks.clear();
        for (const callback of pending) callback(now);
      });
    },
    restore: restoreGetContext,
  };
}

function makeAgent(
  id: string,
  name: string,
  hostId: string,
  parentId: string | null,
): CommGraphAgentNode {
  return {
    id,
    kind: "chat",
    name,
    hostId,
    parentId,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
  };
}

let restoreCanvas: (() => void) | null = null;

beforeEach(() => {
  activeObserverCallbacks = [];
  vi.stubGlobal("IntersectionObserver", ControllableIntersectionObserver);
});

afterEach(() => {
  cleanup();
  restoreCanvas?.();
  restoreCanvas = null;
  registerFindAdapterMock.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  coolAllEpics();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  useAppLocalNotificationsStore.setState({ byId: {} });
});

/** The office floor over `agents`, and the characters each frame draws. */
function renderOffice(
  handle: OpenEpicStoreHandle,
  agents: ReadonlyArray<CommGraphAgentNode>,
) {
  const runtime = installCanvasRuntime();
  restoreCanvas = runtime.restore;

  const drawnCharacters: OfficeSpriteRef[] = [];
  vi.spyOn(OfficePixelArt, "drawOfficeSprite").mockImplementation(
    (_ctx, ref) => {
      if (ref.name === "character") {
        drawnCharacters.push(ref);
      }
    },
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <CommGraphOfficeCanvas
          epicId={EPIC_ID}
          tileInstanceId="comm-graph-office-bot-mascots"
          agents={agents}
          epicAgents={agents}
          placedEvents={[]}
          asOfEvents={[]}
          agentIds={new Set(agents.map((entry) => entry.id))}
          events={[]}
          foreignEndOf={commGraphForeignEndAmong(
            new Set(agents.map((entry) => entry.id)),
          )}
          held={heldFeedOf({})}
          hosts={[]}
          initialHistoryCaughtUp
          playing={false}
          pulse={null}
          pulseKey={null}
          modeToggle={null}
          notice={null}
          position={null}
          view={OFFICE_VIEW}
          officeView={OFFICE_VIEWS.floor}
          ready
          onRegisterFlush={vi.fn()}
          viewPicker={null}
          onCameraChange={vi.fn()}
          canOpenAgentForEvent={() => true}
          canJump={() => false}
          onJump={vi.fn()}
          canJumpToSender={() => false}
          onJumpToSender={vi.fn()}
          canJumpToCreated={() => false}
          onJumpToCreated={vi.fn()}
          onOpenAgent={vi.fn()}
        />
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );

  return { unmount, runtime, drawnCharacters };
}

describe("CommGraphOfficeCanvas bot mascots", () => {
  it("attaches saved bot mascots only to host-compatible bots, keeps threads and workers humanoid, and repaints live on appearance updates with one store listener", () => {
    const handle = warmTask(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Blue Cat Bot",
        chatKind: "bot",
        hostId: HOST_ID,
        appearance: SAVED_LOOK,
      }),
      chatProjection(THREAD_ID, {
        title: "Design thread",
        chatKind: "thread",
        threadOf: BOT_ID,
        parentId: BOT_ID,
        hostId: HOST_ID,
      }),
      chatProjection(WORKER_ID, {
        title: "Test worker",
        chatKind: "agent",
        parentId: BOT_ID,
        hostId: HOST_ID,
      }),
      chatProjection(MISMATCH_BOT_ID, {
        title: "Moved bot",
        chatKind: "bot",
        hostId: "host-other",
        appearance: UPDATED_LOOK,
      }),
    ]);

    const storeWatch = watchStoreListeners(handle);
    const agents: ReadonlyArray<CommGraphAgentNode> = [
      makeAgent(BOT_ID, "Blue Cat Bot", HOST_ID, null),
      makeAgent(THREAD_ID, "Design thread", HOST_ID, BOT_ID),
      makeAgent(WORKER_ID, "Test worker", HOST_ID, BOT_ID),
      makeAgent(MISMATCH_BOT_ID, "Moved bot", HOST_ID, null),
    ];
    const { unmount, runtime, drawnCharacters } = renderOffice(handle, agents);

    setIntersecting(true);
    runtime.step();

    expect(storeWatch.listeners()).toBe(1);
    expect(drawnCharacters).toHaveLength(4);
    const withMascot = drawnCharacters.filter(
      (ref) => ref.appearance?.botMascot !== undefined,
    );
    const withoutMascot = drawnCharacters.filter(
      (ref) => ref.appearance?.botMascot === undefined,
    );
    expect(withMascot).toHaveLength(1);
    expect(withoutMascot).toHaveLength(3);
    expect(withMascot[0].appearance?.botMascot).toEqual(
      chatMascot(BOT_ID, SAVED_LOOK),
    );

    drawnCharacters.length = 0;
    const updatedBot = chatProjection(BOT_ID, {
      title: "Blue Cat Bot",
      chatKind: "bot",
      hostId: HOST_ID,
      appearance: UPDATED_LOOK,
    });
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          allIds: state.chats.allIds,
          byId: { ...state.chats.byId, [BOT_ID]: updatedBot },
        },
      }));
    });
    runtime.step();

    expect(storeWatch.listeners()).toBe(1);
    const repaintedWithMascot = drawnCharacters.filter(
      (ref) => ref.appearance?.botMascot !== undefined,
    );
    expect(repaintedWithMascot).toHaveLength(1);
    expect(repaintedWithMascot[0].appearance?.botMascot).toEqual(
      chatMascot(BOT_ID, UPDATED_LOOK),
    );

    unmount();
    expect(storeWatch.listeners()).toBe(0);
  });

  it("draws a bot known only by its card with the mascot its id gives", () => {
    const handle = warmTask(EPIC_ID, []);
    const { drawnCharacters, runtime } = renderOffice(handle, [
      {
        ...makeAgent("card-bot", "Carded bot", HOST_ID, null),
        card: { kind: "bot", ownerUserId: "user-1" },
      },
    ]);

    setIntersecting(true);
    runtime.step();

    expect(drawnCharacters.map((ref) => ref.appearance?.botMascot)).toEqual([
      chatMascot("card-bot", null),
    ]);
  });
});
