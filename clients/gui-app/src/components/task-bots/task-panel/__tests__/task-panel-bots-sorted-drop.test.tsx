import {
  use,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useDndContext, type DraggableNode } from "@dnd-kit/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  OrganizationCommand,
  OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  readEpicCanvasDragSourceData,
  type EpicCanvasDragSourceData,
  type TaskBotOrderDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import {
  EPIC_ID,
  HOST,
  OWNER,
  bot,
  botRowIds,
  botsListState,
  cleanupBotsListAfterEach,
  mountBotsList,
  resetBotsListBeforeEach,
  type MountedPanel,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";
import {
  useChooseTaskBotsOrdering,
  useTaskBotsOrdering,
} from "@/hooks/organization/organization-bot-orders";
import { BotOrderEditsContext } from "@/hooks/organization/organization-bot-order-edits";
import { useOrganization } from "@/hooks/organization/organization-context";
import { OrganizationProvider } from "@/hooks/organization/organization-provider";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type * as OrderParts from "../task-bots-order-parts";
import type { BotOrderDropZoneProps } from "../task-bots-order-target";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

// What the drag provider would be handed: the list's own drop target and the
// rows' own drag sources, read from the real components as they register.
const registered = vi.hoisted(() => ({
  target: null as TaskBotOrderDropTargetData | null,
  rows: null as ReadonlyMap<unknown, DraggableNode | undefined> | null,
}));

vi.mock("../task-bots-order-parts", async (importOriginal) => {
  const real = await importOriginal<typeof OrderParts>();
  return {
    ...real,
    BotOrderDropZone(props: BotOrderDropZoneProps): ReactNode {
      const { draggableNodes } = useDndContext();
      useLayoutEffect(() => {
        registered.target = props.data;
        registered.rows = draggableNodes;
      });
      return <real.BotOrderDropZone {...props} />;
    },
  };
});

interface CommandCall {
  readonly command: OrganizationCommand;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
}

// The computer the real provider talks to: it serves `served`, and each
// command waits for the case to answer it.
const host = vi.hoisted(() => {
  const served: { current: unknown } = { current: null };
  const commands: CommandCall[] = [];
  const frames: ((frame: unknown) => void)[] = [];
  const pool = { current: false };
  const read = (): Promise<unknown> =>
    Promise.resolve(structuredClone(served.current));
  const client = {
    getActiveHostId: () => hostId.current,
    getRequestContextUserId: () => "owner-user",
    onChange: () => () => undefined,
    requestWithSignal: read,
    request: (method: string, params: OrganizationCommand) =>
      method === "organization.command"
        ? new Promise<unknown>((resolve, reject) =>
            commands.push({ command: params, resolve, reject }),
          )
        : read(),
  };
  const stream = {
    subscribe: () => ({
      onServerFrame: (callback: (frame: unknown) => void) =>
        frames.push(callback),
      close: () => undefined,
    }),
    subscribeAvailabilityRecovered: () => () => undefined,
  };
  const hostId = { current: "" };
  return { served, commands, frames, pool, client, stream, hostId };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => host.client,
  useAuthService: () => ({
    revalidateCurrentContextAfterInvalidation: () => Promise.resolve(null),
  }),
}));
vi.mock("@/lib/host/app-serving-decision", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/host/app-serving-decision")>();
  return {
    ...real,
    readServingTierHostId: (
      method: string,
      callerHostId: string | null,
    ): string | null =>
      method === "organization.command" && host.pool.current
        ? "pool"
        : callerHostId,
  };
});
vi.mock("@/hooks/host/use-pool-tier", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-pool-tier")>()),
  usePoolTierHostClient: <T,>(client: T): T => client,
  useRoutedStreamClient: <T,>(
    _method: string,
    peerHostId: string | null,
    client: T,
  ) => ({ client, peerHostId }),
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: host.hostId.current,
    requestContextUserId: "owner-user",
    canExecute: true,
  }),
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => ({
    hostId: host.hostId.current,
    wsStreamClient: host.stream,
  }),
}));

const ROW_PX = 40;

/** A column of rows, in document order, in a scroller tall enough for all. */
function layOutRows(): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const rows = [...document.querySelectorAll("[data-row-key]")];
      const at = rows.indexOf(this);
      return at === -1
        ? new DOMRect(0, 0, 300, 1000)
        : new DOMRect(0, at * ROW_PX, 300, ROW_PX);
    },
  );
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(1000);
}

// Saved by hand as C, B, A, with a key no row of this list answers to.
const SAVED = ["me:c", "me:gone", "me:b", "me:a"];
// C dragged above A in the list as a sort by name draws it: A, B, C.
const DROPPED = ["me:c", "me:a", "me:b", "me:gone"];
const BY_NAME = { field: "name", direction: "asc" } as const;
const BY_UPDATED = { field: "updated", direction: "desc" } as const;
const SORTED_BUTTON = "Filter bots, ordered by Name ascending";

function view(
  entries: ReadonlyArray<string>,
  version: string,
  failures: OrganizationView["failures"],
): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures,
    botOrders: [{ taskId: EPIC_ID, version, entries: [...entries] }],
  };
}

function deliver(next: OrganizationView): void {
  host.served.current = next;
  const frame = { kind: "snapshot", hasBinaryPayload: false, view: next };
  act(() => host.frames.forEach((callback) => callback(frame)));
}

// What the Ordering menu reads and writes, mounted whether or not the list is,
// and the order the page has been told of when a save's hold ends.
const ordering: { choose: (() => void) | null } = { choose: null };
const servedAtRelease: ReadonlyArray<string>[] = [];

const noSubscription = (): (() => void) => () => undefined;

function OrderingProbe(): ReactNode {
  const edits = use(BotOrderEditsContext)?.edits ?? null;
  const pending = useSyncExternalStore(
    edits?.subscribe ?? noSubscription,
    () => edits?.getSnapshot().saves.has(EPIC_ID) === true,
  );
  const read = useTaskBotsOrdering(EPIC_ID);
  const choose = useChooseTaskBotsOrdering(EPIC_ID);
  const readView = useOrganization()?.readView;
  useLayoutEffect(() => {
    let held = false;
    return edits?.subscribe(() => {
      const saving = edits.getSnapshot().saves.has(EPIC_ID);
      if (held && !saving)
        servedAtRelease.push(
          readView?.()?.botOrders?.find((order) => order.taskId === EPIC_ID)
            ?.entries ?? [],
        );
      held = saving;
    });
  }, [edits, readView]);
  useLayoutEffect(() => {
    ordering.choose = () => choose(BY_UPDATED);
  });
  return (
    <>
      <output data-testid="ordering">
        {read === null ? "custom" : read.field}
      </output>
      <output data-testid="save">{pending ? "out" : "none"}</output>
    </>
  );
}

let panel: MountedPanel | null = null;

function show(list: "visible" | "unmounted"): void {
  if (panel === null) throw new Error("the list is not mounted");
  panel.view.rerender(
    <QueryClientProvider client={panel.queryClient}>
      <OrganizationProvider>
        <OrderingProbe />
        {panel.panelTree(list)}
      </OrganizationProvider>
    </QueryClientProvider>,
  );
}

/** Draws the list under `sort` through the real provider. */
async function mountSorted(
  sort: typeof BY_NAME | typeof BY_UPDATED,
  updatedAt: readonly [number, number, number],
  source: "task" | "layout" | "custom",
): Promise<void> {
  act(() => {
    if (source === "task") {
      useLeftPanelStore.getState().setBotsOrdering(EPIC_ID, sort);
      return;
    }
    const byEpic = { ...useLeftPanelStore.getState().botsOrderingByEpicId };
    delete byEpic[EPIC_ID];
    useLeftPanelStore.setState({ botsOrderingByEpicId: byEpic });
    useLayoutStore.setState((state) => ({
      arrangement: {
        ...state.arrangement,
        botsOrdering: source === "custom" ? null : sort,
      },
    }));
  });
  panel = mountBotsList([
    bot("a", updatedAt[0]),
    bot("b", updatedAt[1]),
    bot("c", updatedAt[2]),
  ]);
  const ref = { kind: "epic" as const, id: botsListState.tabId };
  useTabsStore.setState({
    items: [{ kind: "tab", id: tabItemId(ref), ref }],
    stripOrder: [ref],
    activeItemId: tabItemId(ref),
  });
  show("visible");
  // The provider has the task's order once the hand-saved one is drawable.
  await waitFor(() => expect(host.frames.length).toBeGreaterThan(0));
  deliver(view(SAVED, "1", []));
}

function dragSource(chatId: string): EpicCanvasDragSourceData {
  for (const node of registered.rows?.values() ?? []) {
    const data = readEpicCanvasDragSourceData(node?.data.current);
    if (data?.kind === "sidebar-node" && data.nodeId === chatId) return data;
  }
  throw new Error(`no drag source for ${chatId}`);
}

/** Releases at the top edge of `before`'s measured home row. */
function dropBefore(moved: string, before: string): void {
  const target = registered.target;
  if (target === null) throw new Error("the list registered no drop target");
  const row = screen
    .getAllByTestId("task-panel-bot-row")
    .find((candidate) => candidate.getAttribute("data-chat-id") === before)
    ?.closest("[data-row-key]");
  if (row === null || row === undefined) throw new Error(`no row ${before}`);
  const point = { x: 10, y: row.getBoundingClientRect().top + 2 };
  act(() => {
    const source = dragSource(moved);
    const grabbed = {
      ...source,
      botGrab: { rowKey: `bot:${moved}`, offset: 2 },
    };
    target.drop(grabbed, target.preview(grabbed, point), point);
  });
}

function updateChat(chatId: string, updatedAt: number): void {
  const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (session === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    session.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [chatId]: { ...state.chats.byId[chatId], updatedAt },
        },
      },
    }));
  });
}

function buttonName(): string | null {
  return screen
    .getByTestId("task-panel-bots-filter")
    .getAttribute("aria-label");
}

function readOrdering(): string | null {
  return screen.getByTestId("ordering").textContent;
}

function readPending(): string | null {
  return screen.getByTestId("save").textContent;
}

function storedOrdering(): unknown {
  return useLeftPanelStore.getState().botsOrderingByEpicId[EPIC_ID];
}

/** Drops A above C in Custom or C above A when sorted by name, and returns the save. */
async function dropUnderOrdering(
  source: "task" | "layout" | "custom",
): Promise<CommandCall> {
  await mountSorted(BY_NAME, [1, 2, 3], source);
  await waitFor(() =>
    expect(botRowIds()).toEqual(
      source === "custom" ? ["c", "b", "a"] : ["a", "b", "c"],
    ),
  );
  if (source === "custom") dropBefore("a", "c");
  else dropBefore("c", "a");
  await waitFor(() => expect(host.commands).toHaveLength(1));
  expect(readOrdering()).toBe("custom");
  return host.commands[0];
}

beforeEach(() => {
  resetBotsListBeforeEach();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER, username: "Person" },
  });
  host.hostId.current = HOST;
  host.served.current = view(SAVED, "1", []);
  recordNegotiatedHostManifest(HOST, {
    "organization.read": { major: 1, minor: 2 },
    "organization.refresh": { major: 1, minor: 2 },
    "organization.command": { major: 1, minor: 1 },
  });
  recordNegotiatedStreamMethodVersions(
    HOST,
    new Map([["organization.subscribe", { major: 1, minor: 2 }]]),
  );
  layOutRows();
});

afterEach(() => {
  cleanupBotsListAfterEach();
  vi.restoreAllMocks();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useLeftPanelStore.getState().setBotsOrdering(EPIC_ID, null);
  useEpicDndStore.getState().dragEnded();
  host.commands.length = 0;
  host.frames.length = 0;
  host.pool.current = false;
  registered.target = null;
  registered.rows = null;
  ordering.choose = null;
  servedAtRelease.length = 0;
  panel = null;
});

type Refusal = (save: CommandCall) => Promise<void>;

const REFUSALS: ReadonlyArray<readonly [string, boolean, Refusal]> = [
  [
    "the send throws",
    false,
    async (save) => {
      await act(() => {
        save.reject(new Error("socket closed"));
        return Promise.resolve();
      });
    },
  ],
  [
    "the pool refuses it",
    true,
    async (save) => {
      await act(() => {
        save.reject(
          new HostRpcError({
            code: "RPC_ERROR",
            message: "Task organization access denied",
            requestId: "request-refused",
            method: "organization.command",
            fatalDetails: null,
          }),
        );
        return Promise.resolve();
      });
    },
  ],
  [
    "the computer takes it and then fails to save it",
    false,
    async (save) => {
      await act(() => {
        save.resolve({});
        return Promise.resolve();
      });
      deliver(
        view(SAVED, "1", [
          {
            commandIds: [save.command.commandId],
            scope: `botOrder:${EPIC_ID}`,
            reason: "conflict",
            message: "changed elsewhere",
          },
        ]),
      );
    },
  ],
];

describe("a bot dropped on a sorted Bots list", () => {
  it("writes explicit Custom through the provider for an inherited-Custom drop", async () => {
    const save = await dropUnderOrdering("custom");
    host.pool.current = true;
    expect(
      Object.hasOwn(useLeftPanelStore.getState().botsOrderingByEpicId, EPIC_ID),
    ).toBe(false);

    if (save.command.action.kind !== "botOrder")
      throw new Error("Expected a bot order");
    host.served.current = view(save.command.action.entries, "2", []);
    await act(() => {
      save.resolve({});
      return Promise.resolve();
    });

    await waitFor(() => expect(storedOrdering()).toBeNull());
    expect(readOrdering()).toBe("custom");
  });

  it("leaves inherited Custom absent when its drop is refused", async () => {
    const save = await dropUnderOrdering("custom");
    await waitFor(() => expect(readPending()).toBe("out"));
    await act(() => {
      save.reject(new Error("socket closed"));
      return Promise.resolve();
    });

    await waitFor(() => expect(readPending()).toBe("none"));
    expect(
      Object.hasOwn(useLeftPanelStore.getState().botsOrderingByEpicId, EPIC_ID),
    ).toBe(false);
    expect(readOrdering()).toBe("custom");
  });

  it("writes explicit Custom for a kept drop under the layout sort", async () => {
    host.pool.current = true;
    const save = await dropUnderOrdering("layout");
    expect(
      Object.hasOwn(useLeftPanelStore.getState().botsOrderingByEpicId, EPIC_ID),
    ).toBe(false);

    host.served.current = view(DROPPED, "2", []);
    await act(() => {
      save.resolve({});
      return Promise.resolve();
    });

    await waitFor(() => expect(storedOrdering()).toBeNull());
    expect(readOrdering()).toBe("custom");
    act(() => {
      useLayoutStore.setState((state) => ({
        arrangement: { ...state.arrangement, botsOrdering: BY_UPDATED },
      }));
    });
    expect(readOrdering()).toBe("custom");
    expect(botRowIds()).toEqual(["c", "a", "b"]);
  });

  it("does not store Custom when a drop under the layout sort is refused", async () => {
    const save = await dropUnderOrdering("layout");

    await act(() => {
      save.reject(new Error("socket closed"));
      return Promise.resolve();
    });

    expect(
      Object.hasOwn(useLeftPanelStore.getState().botsOrderingByEpicId, EPIC_ID),
    ).toBe(false);
    expect(readOrdering()).toBe("name");
    expect(botRowIds()).toEqual(["a", "b", "c"]);
  });

  it("saves the list as drawn with the bot moved, and reads Custom", async () => {
    const save = await dropUnderOrdering("task");

    expect(save.command.action).toEqual({
      kind: "botOrder",
      taskId: EPIC_ID,
      expectedVersion: "1",
      entries: DROPPED,
    });
    expect(botRowIds()).toEqual(["c", "a", "b"]);
    expect(buttonName()).toBe("Filter bots");
  });

  it.each(REFUSALS)(
    "puts the sort back when %s, the list shut meanwhile",
    async (_how, pool, refuse) => {
      host.pool.current = pool;
      const save = await dropUnderOrdering("task");
      show("unmounted");

      await refuse(save);

      await waitFor(() => expect(readOrdering()).toBe("name"));
      expect(storedOrdering()).toEqual(BY_NAME);
      show("visible");
      expect(botRowIds()).toEqual(["a", "b", "c"]);
      expect(buttonName()).toBe(SORTED_BUTTON);
    },
  );

  it.each([
    ["refused", (save: CommandCall) => save.reject(new Error("socket closed"))],
    ["kept", (save: CommandCall) => save.resolve({})],
  ])(
    "leaves an ordering chosen before the save is %s",
    async (_how, answer) => {
      host.pool.current = true;
      const save = await dropUnderOrdering("task");
      await waitFor(() => expect(readPending()).toBe("out"));
      act(() => ordering.choose?.());
      expect(readOrdering()).toBe("updated");
      host.served.current = view(DROPPED, "2", []);

      await act(() => {
        answer(save);
        return Promise.resolve();
      });

      await waitFor(() => expect(readPending()).toBe("none"));
      expect(readOrdering()).toBe("updated");
      expect(storedOrdering()).toEqual(BY_UPDATED);
    },
  );

  // Nothing holds the dropped order for a task the window no longer shows, so
  // it is drawn in its sort until the save is kept.
  it("draws the sort while the task is not shown, and Custom once kept", async () => {
    host.pool.current = true;
    const save = await dropUnderOrdering("task");

    act(() => {
      useTabsStore.setState({ activeItemId: null });
    });
    expect(readOrdering()).toBe("name");
    expect(storedOrdering()).toEqual(BY_NAME);

    host.served.current = view(DROPPED, "2", []);
    await act(() => {
      save.resolve({});
      return Promise.resolve();
    });

    await waitFor(() => expect(storedOrdering()).toBeNull());
  });

  it("keeps Custom once the pool has the save", async () => {
    host.pool.current = true;
    const save = await dropUnderOrdering("task");
    host.served.current = view(DROPPED, "2", []);

    await act(() => {
      save.resolve({});
      return Promise.resolve();
    });

    await waitFor(() => expect(storedOrdering()).toBeNull());
    expect(botRowIds()).toEqual(["c", "a", "b"]);
    expect(buttonName()).toBe("Filter bots");
  });

  // The pool shows a save only to the read after it; releasing before the page
  // has that answer would draw the earlier order again for a turn.
  it("holds the dropped order until the page has the pool's answer", async () => {
    host.pool.current = true;
    const save = await dropUnderOrdering("task");
    host.served.current = view(DROPPED, "2", []);

    save.resolve({});

    await waitFor(() => expect(servedAtRelease).toEqual([DROPPED]));
  });

  it("keeps Custom once the computer serves the save it took", async () => {
    const save = await dropUnderOrdering("task");
    await act(() => {
      save.resolve({});
      return Promise.resolve();
    });

    // Taken is not saved yet: the sort is still what is kept.
    expect(storedOrdering()).toEqual(BY_NAME);

    deliver(view(DROPPED, "2", []));

    await waitFor(() => expect(storedOrdering()).toBeNull());
    expect(botRowIds()).toEqual(["c", "a", "b"]);
  });

  // A chat written to under the pointer would move the row the drop is aimed at.
  it("moves no row while a bot is dragged", async () => {
    await mountSorted(BY_UPDATED, [3, 2, 1], "task");
    await waitFor(() => expect(botRowIds()).toEqual(["a", "b", "c"]));
    act(() => {
      useEpicDndStore.getState().canvasDragStarted(dragSource("a"), null);
    });

    updateChat("c", 9);
    expect(botRowIds()).toEqual(["a", "b", "c"]);

    act(() => {
      useEpicDndStore.getState().dragEnded();
    });
    expect(botRowIds()).toEqual(["c", "a", "b"]);
  });

  // The saved order is C, B, A: a save here would rewrite it unasked.
  it("saves nothing and keeps the sort when the drop moves nothing", async () => {
    await mountSorted(BY_NAME, [1, 2, 3], "task");
    await waitFor(() => expect(botRowIds()).toEqual(["a", "b", "c"]));

    dropBefore("a", "a");

    expect(host.commands).toHaveLength(0);
    expect(storedOrdering()).toEqual(BY_NAME);
    expect(botRowIds()).toEqual(["a", "b", "c"]);
  });
});
