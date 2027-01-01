import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import { GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS } from "@traycer/protocol/host/epic/chat-records";
import {
  hostRpcRegistry,
  type GuiHarnessId,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  CourierWorker,
  CourierWorkerLists,
} from "@/components/courier/courier-worker-lists";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import { ARTIFACT_TAB_DND_TYPE } from "@/components/epic-canvas/dnd/dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  setWorkerListOpen,
  type WorkerList,
} from "@/stores/task-bots/working-agents-open-store";
import { courierWorker, courierWorkerLists } from "./courier-workers-fixture";

interface DirStub {
  readonly awaitsFirstListing: () => boolean;
  readonly list: () => Promise<readonly HostDirectoryEntry[]>;
  readonly findById: (id: string) => HostDirectoryEntry | null;
  readonly onChange: (cb: () => void) => { readonly dispose: () => void };
}
interface DirBinding {
  readonly directory: DirStub;
  readonly auth: null;
}
type Step = readonly [
  number | null,
  number,
  number,
  number,
  string | null,
  string | null,
];

const clientsByHost = vi.hoisted(
  () => new Map<string, HostClient<HostRpcRegistry>>(),
);
const dirState = vi.hoisted((): { binding: DirBinding | null } => ({
  binding: null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : (clientsByHost.get(hostId) ?? null),
}));
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (target: HostDirectoryEntry | null) =>
    target === null ? null : (clientsByHost.get(target.hostId) ?? null),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => dirState.binding,
}));
vi.mock("@/lib/host", async () => ({
  ...(await import("@/lib/host/runtime")),
  useHostBinding: () => dirState.binding,
}));

const [HOST_A, HOST_B, EPIC_ID, CHAT_ID] = [
  "host-1",
  "host-b",
  "epic-worker-windowing",
  "bot-worker-windowing",
];
const [FINE_PX, COARSE_PX, TALL_PX] = [32, 44, 60];
const [VIEWPORT_PX, THRESHOLD] = [360, 64];
const MODELS: Readonly<Record<string, string>> = {
  "gpt-6.3-astra": "GPT-6.3-Astra",
  opus: "Claude Opus 5.5",
  default: "Default (Sonnet 4.6)",
  "kimi-k3": "Kimi K3",
  "grok-4.7": "Grok 4.7",
  "deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
};
const METHODS = [
  "agent.stop",
  "epic.getChatRunSettingsBatch",
  "agent.gui.listModels",
];

const realMatchMedia = window.matchMedia.bind(window);
const activeClients: QueryClient[] = [];
let restoreOffsetHeight: (() => void) | null = null;
let restoreResizeObserver: (() => void) | null = null;

function openDeferred() {
  let resolveFn: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

function settings(harnessId: GuiHarnessId, model: string): ChatRunSettings {
  return {
    ultracode: false,
    harnessId,
    model,
    permissionMode: "full_access",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
}

function makeWorkers(
  prefix: string,
  count: number,
  overrides: Partial<CourierWorker>,
): ReadonlyArray<CourierWorker> {
  return Array.from({ length: count }, (_unused, i) =>
    courierWorker(`${prefix}-${String(i).padStart(3, "0")}`, {
      hostId: HOST_A,
      ...overrides,
    }),
  );
}

function createHarness(
  hostIds: ReadonlyArray<string>,
  settingsFor: (chatId: string) => ChatRunSettings | null,
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  activeClients.push(qc);
  const entries: ReadonlyArray<HostDirectoryEntry> = [
    { ...mockLocalHostEntry, hostId: HOST_A },
    { ...mockRemoteHostEntry, hostId: HOST_B },
  ];
  const listeners = new Set<() => void>();
  const dirListWaiters = new Set<() => void>();
  const stopCallWaiters = new Set<() => void>();
  let [attached, dirLists] = [0, 0];
  const directory: DirStub = {
    awaitsFirstListing: () => false,
    list: () => {
      dirLists += 1;
      for (const wake of [...dirListWaiters]) wake();
      return Promise.resolve(entries);
    },
    findById: (id) => entries.find((e) => e.hostId === id) ?? null,
    onChange: (cb) => {
      listeners.add(cb);
      attached += 1;
      return {
        dispose: () => {
          listeners.delete(cb);
        },
      };
    },
  };
  dirState.binding = { directory, auth: null };
  const batches: Array<{ hostId: string; chatIds: ReadonlyArray<string> }> = [];
  const stops: Array<{
    method: "agent.stop";
    hostId: string;
    agentId: string;
    epicId: string;
    cascade: boolean;
  }> = [];
  const gates: {
    batch: ((ids: ReadonlyArray<string>) => Promise<void>) | null;
    stop: ((id: string) => Promise<void>) | null;
  } = { batch: null, stop: null };
  clientsByHost.clear();

  for (const hostId of hostIds) {
    const entry = entries.find((e) => e.hostId === hostId) ?? null;
    if (entry === null) throw new Error(`unknown host ${hostId}`);
    let reqId = 0;
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `${hostId}-${String(++reqId)}`,
      handlers: {
        "agent.stop": async (params) => {
          stops.push({ method: "agent.stop", hostId, ...params });
          for (const wake of [...stopCallWaiters]) wake();
          if (gates.stop !== null) await gates.stop(params.agentId);
          return { stoppedAgentIds: [params.agentId] };
        },
        "epic.getChatRunSettingsBatch": async (params) => {
          batches.push({ hostId, chatIds: params.chatIds });
          if (gates.batch !== null) await gates.batch(params.chatIds);
          return {
            entries: params.chatIds.map((id) => ({
              chatId: id,
              settings: settingsFor(id),
            })),
          };
        },
        "agent.gui.listModels": (params) => ({
          harnessId: params.harnessId,
          models: Object.entries(MODELS).map(([slug, label]) => ({
            harnessId: params.harnessId,
            slug,
            label,
            description: null,
            contextWindow: null,
            maxOutputTokens: null,
            defaultReasoningEffort: null,
            supportedReasoningEfforts: [],
            defaultServiceTier: null,
            supportedServiceTiers: [],
            deprecationNotice: null,
            metadata:
              slug === "default" ? { resolvedModel: "claude-opus-5-6" } : {},
          })),
        }),
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(qc),
      findHostById: (id) => (id === hostId ? entry : null),
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "t" }),
    );
    clientsByHost.set(hostId, spine.createRequester(entry));
    recordNegotiatedHostMethods(hostId, METHODS);
  }
  let rerender: ((ui: ReactElement) => void) | null = null;
  return {
    batchCalls: (hostId: string | null) =>
      batches
        .filter((c) => hostId === null || c.hostId === hostId)
        .map((c) => c.chatIds),
    stopCalls: () => stops,
    waitForStopCall: (count: number): Promise<void> => {
      if (stops.length >= count) return Promise.resolve();
      return new Promise((resolve) => {
        const check = (): void => {
          if (stops.length < count) return;
          stopCallWaiters.delete(check);
          resolve();
        };
        stopCallWaiters.add(check);
      });
    },
    waitForDirList: (count: number): Promise<void> => {
      if (dirLists >= count) return Promise.resolve();
      return new Promise((resolve) => {
        const check = (): void => {
          if (dirLists < count) return;
          dirListWaiters.delete(check);
          resolve();
        };
        dirListWaiters.add(check);
      });
    },
    dirStats: (): readonly [number, number, number] => [
      listeners.size,
      attached,
      dirLists,
    ],
    gates,
    queryClient: qc,
    renderLine: (lists: CourierWorkerLists, open: WorkerList | null) => {
      const stopTargets: ReadonlyArray<AgentRow> = lists.working.flatMap(
        (w): ReadonlyArray<AgentRow> =>
          w.hostId === null
            ? []
            : [
                {
                  id: w.id,
                  title: w.title,
                  activity: "turn",
                  hostId: w.hostId,
                },
              ],
      );
      setWorkerListOpen(EPIC_ID, CHAT_ID, open);
      // TabHostContext supplies useTabHostId without TabDraftMirrorMount,
      // which would attach an unrelated directory.onChange outside the list.
      const tree = (
        <QueryClientProvider client={qc}>
          <TabHostContext value={HOST_A}>
            <TooltipProvider>
              <CourierWorkingLine
                epicId={EPIC_ID}
                chatId={CHAT_ID}
                self={{
                  id: CHAT_ID,
                  title: "Bot",
                  activity: "turn",
                  hostId: HOST_A,
                }}
                workers={lists}
                stopTargets={stopTargets}
                working
                stepShown
              />
            </TooltipProvider>
          </TabHostContext>
        </QueryClientProvider>
      );
      if (rerender === null) rerender = render(tree).rerender;
      else rerender(tree);
    },
  };
}

function listEl(list: WorkerList): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    `[data-worker-list="${list}"]`,
  );
  if (el === null) throw new Error(`missing [data-worker-list="${list}"]`);
  return el;
}

function queryRow(list: HTMLElement, id: string): HTMLElement | null {
  return list.querySelector<HTMLElement>(`[data-worker-id="${id}"]`);
}

function rowById(list: HTMLElement, id: string): HTMLElement {
  const el = queryRow(list, id);
  if (el === null) throw new Error(`missing row ${id}`);
  return el;
}

function rowBtn(row: HTMLElement, kind: "open" | "stop"): HTMLButtonElement {
  const el =
    kind === "open"
      ? row.querySelector("[data-worker-open]")
      : within(row).getByRole("button", { name: "Stop" });
  if (!(el instanceof HTMLButtonElement)) throw new Error(`missing ${kind}`);
  return el;
}

function spacerHeights(list: HTMLElement): ReadonlyArray<number> {
  return Array.from(list.children)
    .filter(
      (c): c is HTMLElement =>
        c instanceof HTMLElement &&
        c.getAttribute("aria-hidden") === "true" &&
        c.style.height !== "",
    )
    .map((s) => Number.parseFloat(s.style.height));
}

function scrollList(list: HTMLElement, scrollTop: number): void {
  act(() => {
    list.scrollTop = scrollTop;
    fireEvent.scroll(list);
  });
}

function expectRows(
  list: HTMLElement,
  present: ReadonlyArray<string>,
  absent: ReadonlyArray<string>,
): void {
  for (const id of present) expect(queryRow(list, id)).not.toBeNull();
  for (const id of absent) expect(queryRow(list, id)).toBeNull();
}

async function expectModel(
  list: HTMLElement,
  id: string,
  label: string,
): Promise<void> {
  const node = await within(rowById(list, id)).findByTestId(
    "courier-worker-model",
  );
  expect(node.textContent).toBe(label);
}

function modelText(list: HTMLElement, id: string): string | null {
  return (
    within(rowById(list, id)).queryByTestId("courier-worker-model")
      ?.textContent ?? null
  );
}

async function verifySteps(
  list: HTMLElement,
  spec: readonly [number, number, boolean, boolean],
  steps: ReadonlyArray<Step>,
): Promise<void> {
  const [total, rowPx, uniform, asyncWait] = spec;
  for (const [offset, min, max, spacerCount, present, absent] of steps) {
    if (offset !== null) scrollList(list, offset);
    const check = (): void => {
      const rows = list.querySelectorAll<HTMLElement>(
        '[data-testid="courier-worker-row"]',
      );
      const idx = Array.from(rows, (r) => Number(r.dataset.index));
      expect(idx.length).toBeGreaterThanOrEqual(min);
      expect(idx.length).toBeLessThanOrEqual(max);
      expect(new Set(idx).size).toBe(idx.length);
      for (let i = 0; i < idx.length; i += 1) {
        expect(idx[i]).toBeGreaterThanOrEqual(0);
        expect(idx[i]).toBeLessThan(total);
        if (i > 0) expect(idx[i]).toBe(idx[i - 1] + 1);
      }
      const spacers = spacerHeights(list);
      const sum = spacers.reduce((acc, h) => acc + h, 0);
      expect(spacers).toHaveLength(spacerCount);
      if (uniform) {
        const exp: number[] = [];
        if (idx[0] > 0) exp.push(idx[0] * rowPx);
        if (idx[idx.length - 1] < total - 1) {
          exp.push((total - 1 - idx[idx.length - 1]) * rowPx);
        }
        expect(spacers).toEqual(exp);
        expect(idx.length * rowPx + sum).toBe(total * rowPx);
      } else {
        expect(idx.length * rowPx + sum).toBeGreaterThan(total * FINE_PX);
      }
      if (offset === null) expect(idx[0]).toBe(0);
      if (offset !== null && offset >= (total - 12) * rowPx) {
        expect(idx[idx.length - 1]).toBe(total - 1);
      }
      if (present !== null) expect(queryRow(list, present)).not.toBeNull();
      if (absent !== null) expect(queryRow(list, absent)).toBeNull();
    };
    if (asyncWait) await waitFor(check);
    else check();
  }
}

beforeEach(() => {
  useAuthStore.setState({
    contextMetadata: { userId: "v-1", username: "v-1" },
  });
  useEpicDndStore.setState(useEpicDndStore.getInitialState(), true);
});

afterEach(() => {
  if (restoreResizeObserver !== null) {
    restoreResizeObserver();
    restoreResizeObserver = null;
  }
  if (restoreOffsetHeight !== null) {
    restoreOffsetHeight();
    restoreOffsetHeight = null;
  }
  vi.restoreAllMocks();
  cleanup();
  setWorkerListOpen(EPIC_ID, CHAT_ID, null);
  resetNegotiatedManifests();
  dirState.binding = null;
  clientsByHost.clear();
  for (const client of activeClients.splice(0)) client.clear();
  useEpicDndStore.setState(useEpicDndStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("CourierWorkerList windowing and count-boundary focus", () => {
  it("renders <= 64 directly and retains scroll and focus across 64 <-> 65 and scope resets", () => {
    const w64 = {
      working: courierWorkerLists({
        working: THRESHOLD,
        waiting: 0,
        failed: 0,
      }).working,
      failed: makeWorkers("f", 70, { failed: true, activity: null }),
    };
    const h = createHarness([HOST_A], () => null);
    h.renderLine(w64, "working");
    const chip = screen.getByRole("button", { name: "Workers, 64 working" });
    expect(chip.textContent).toBe("64");
    const list = listEl("working");
    const rows = list.querySelectorAll('[data-testid="courier-worker-row"]');
    expect(rows).toHaveLength(THRESHOLD);
    expect(rows[0].hasAttribute("data-index")).toBe(false);
    expect(spacerHeights(list)).toEqual([]);

    const row59 = rowBtn(rowById(list, "turn-59"), "open");
    act(() => {
      row59.focus();
    });
    scrollList(list, 1280);
    expect(list.scrollTop).toBe(1280);
    expect(document.activeElement).toBe(row59);

    const w65 = {
      working: [
        ...w64.working,
        courierWorker("turn-64", { pendingMove: true }),
      ],
      failed: w64.failed,
    };
    h.renderLine(w65, "working");
    expect(listEl("working")).toBe(list);
    expect(list.scrollTop).toBe(1280);
    expect(
      list.querySelectorAll('[data-testid="courier-worker-row"]').length,
    ).toBeLessThan(65);
    expect(spacerHeights(list).length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(row59);
    expectRows(list, ["turn-40", "turn-58", "turn-60"], ["turn-0"]);

    h.renderLine(w64, "working");
    expect(listEl("working")).toBe(list);
    expect(list.scrollTop).toBe(1280);
    expect(document.activeElement).toBe(row59);

    scrollList(list, 800);
    expect(list.scrollTop).toBe(800);
    h.renderLine(w65, "working");
    expect(listEl("working")).toBe(list);
    expect(list.scrollTop).toBe(800);
    expect(document.activeElement).toBe(row59);
    expectRows(list, ["turn-25", "turn-58", "turn-60"], ["turn-0", "turn-48"]);

    h.renderLine(w65, "failed");
    expect(listEl("failed").scrollTop).toBe(0);
  });

  it("bounds 520 workers and updates spacers top -> mid -> end", async () => {
    const user = userEvent.setup();
    const total = 520;
    createHarness([HOST_A], () => null).renderLine(
      courierWorkerLists({ working: total, waiting: 0, failed: 0 }),
      null,
    );
    const chip = screen.getByRole("button", { name: "Workers, 520 working" });
    expect(chip.textContent).toBe("520");
    await user.click(chip);
    const list = listEl("working");
    expect(screen.getByTestId("courier-workers-stop-all")).toBeTruthy();
    await verifySteps(
      list,
      [total, FINE_PX, true, false],
      [
        [null, 12, 32, 1, "turn-0", "turn-519"],
        [260 * FINE_PX, 12, 40, 2, "turn-260", "turn-0"],
        [total * FINE_PX - VIEWPORT_PX, 12, 32, 1, "turn-519", "turn-0"],
      ],
    );
    expect(screen.getByTestId("courier-workers-stop-all")).toBeTruthy();
    expect(chip.textContent).toBe("520");
  });
});

describe("real AgentStopButton and shared directory subscription", () => {
  it("shares 1 directory sub across both lists and keeps Stop pending", async () => {
    const user = userEvent.setup();
    const working = makeWorkers("w", 160, { harnessId: null });
    const failed = makeWorkers("f", 70, {
      harnessId: null,
      failed: true,
      activity: null,
    });
    const h = createHarness([HOST_A], () => null);
    h.renderLine({ working, failed }, "failed");
    await h.waitForDirList(1);
    expect(h.dirStats()).toEqual([1, 1, 1]);

    const chip = screen.getByRole("button", { name: "Workers, 160 working" });
    await user.click(chip);
    const list = listEl("working");
    expect(
      list.querySelectorAll('[data-testid="courier-worker-row"]').length,
    ).toBeGreaterThanOrEqual(20);
    expect(h.dirStats()).toEqual([1, 1, 1]);

    const stopDeferred = openDeferred();
    h.gates.stop = async (id) => {
      if (id === "w-002") await stopDeferred.promise;
    };
    const stop2 = (): HTMLButtonElement =>
      rowBtn(rowById(list, "w-002"), "stop");
    try {
      await user.click(stop2());
      await h.waitForStopCall(1);
      expect(h.stopCalls()).toEqual([
        {
          method: "agent.stop",
          hostId: HOST_A,
          agentId: "w-002",
          epicId: EPIC_ID,
          cascade: true,
        },
      ]);
      expect(stop2().disabled).toBe(true);
      expect(rowBtn(rowById(list, "w-003"), "stop").disabled).toBe(false);

      act(() => {
        chip.focus();
      });
      expect(document.activeElement).toBe(chip);

      scrollList(list, 120 * FINE_PX);
      expect(queryRow(list, "w-002")).toBeNull();
      expect(h.dirStats().slice(0, 2)).toEqual([1, 1]);

      scrollList(list, 0);
      expect(stop2().disabled).toBe(true);
      await user.click(stop2());
      expect(h.stopCalls()).toHaveLength(1);
      expect(rowBtn(rowById(list, "w-003"), "stop").disabled).toBe(false);

      stopDeferred.resolve();
      await waitFor(() => {
        expect(stop2().disabled).toBe(false);
      });
      expect(h.stopCalls()).toHaveLength(1);
    } finally {
      stopDeferred.resolve();
    }

    await user.click(screen.getByRole("button", { name: "70 failed" }));
    listEl("failed");
    expect(h.dirStats()).toEqual([1, 1, 1]);
  });

  it("names a worker's computer in both lists only where it is not the bot's", async () => {
    const h = createHarness([HOST_A, HOST_B], () => null);
    const lists = {
      working: [
        courierWorker("here", { hostId: HOST_A }),
        courierWorker("there", { hostId: HOST_B }),
        courierWorker("unlisted", { hostId: "host-gone" }),
        courierWorker("hostless", { hostId: null }),
      ],
      failed: [courierWorker("broken", { hostId: HOST_B, failed: true })],
    };
    const hostTexts = (list: WorkerList): ReadonlyArray<string | null> =>
      lists[list].map(
        ({ id }) =>
          within(rowById(listEl(list), id)).queryByTestId("courier-worker-host")
            ?.textContent ?? null,
      );

    h.renderLine(lists, "working");
    await screen.findByText(mockRemoteHostEntry.label);
    expect(hostTexts("working")).toEqual([
      null,
      mockRemoteHostEntry.label,
      null,
      null,
    ]);

    h.renderLine(lists, "failed");
    expect(hostTexts("failed")).toEqual([mockRemoteHostEntry.label]);
  });
});

describe("WorkerModelsReader lazy chunking and scope reset", () => {
  it("batches 50-ID chunks per host and refreshes on reopen", async () => {
    const user = userEvent.setup();
    const hostA = makeWorkers("a", 180, { harnessId: "codex" });
    const hostB = makeWorkers("b", 10, { hostId: HOST_B, harnessId: "claude" });
    const working = [...hostA, ...hostB];
    const endScroll = working.length * FINE_PX - VIEWPORT_PX;
    let [c0, c2, hostBSet] = [
      settings("codex", "gpt-6.3-astra"),
      settings("codex", "gpt-6.3-astra"),
      settings("claude", "opus"),
    ];

    const h = createHarness([HOST_A, HOST_B], (id) => {
      if (id.startsWith("b-")) return hostBSet;
      if (id === "a-110") return c2;
      const inChunk0 =
        id.startsWith("a-0") &&
        Number(id.slice(2)) < GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS;
      return inChunk0 ? c0 : settings("codex", "gpt-6.3-astra");
    });
    h.renderLine({ working, failed: [] }, null);
    expect(h.queryClient.isFetching()).toBe(0);
    expect(h.batchCalls(null)).toEqual([]);

    const chip = screen.getByRole("button", { name: "Workers, 190 working" });
    await user.click(chip);
    const list = listEl("working");
    await expectModel(list, "a-000", "GPT-6.3-Astra");
    expect(h.batchCalls(HOST_A)).toEqual([
      hostA.slice(0, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS).map((w) => w.id),
    ]);
    expect(h.batchCalls(HOST_B)).toEqual([]);

    const chunkSteps: ReadonlyArray<readonly [number, string, number]> = [
      [58 * FINE_PX, "a-055", 2],
      [115 * FINE_PX, "a-110", 3],
    ];
    for (const [off, id, count] of chunkSteps) {
      scrollList(list, off);
      await expectModel(list, id, "GPT-6.3-Astra");
      expect(h.batchCalls(HOST_A)).toHaveLength(count);
      expect(h.batchCalls(HOST_B)).toEqual([]);
    }

    scrollList(list, endScroll);
    await expectModel(list, "b-009", "Claude Opus 5.5");
    expect(modelText(list, "a-175")).toBe("GPT-6.3-Astra");
    expect(h.batchCalls(HOST_A)).toHaveLength(4);
    expect(h.batchCalls(HOST_B)).toEqual([hostB.map((w) => w.id)]);

    for (const off of [115 * FINE_PX, 58 * FINE_PX, 0]) scrollList(list, off);
    expect(h.queryClient.isFetching()).toBe(0);
    expect(modelText(list, "a-000")).toBe("GPT-6.3-Astra");
    expect(h.batchCalls(HOST_A)).toHaveLength(4);
    expect(h.batchCalls(HOST_B)).toHaveLength(1);

    await user.click(chip);
    expect(screen.queryByRole("group")).toBeNull();
    c0 = settings("opencode", "kimi-k3");
    c2 = settings("grok", "grok-4.7");
    hostBSet = settings("traycer", "deepseek-v4.1-flash");

    await user.click(chip);
    const reopened = listEl("working");
    await expectModel(reopened, "a-000", "Kimi K3");
    expect(h.batchCalls(HOST_A)).toHaveLength(5);

    scrollList(reopened, 115 * FINE_PX);
    await expectModel(reopened, "a-110", "Grok 4.7");
    expect(h.batchCalls(HOST_A)).toHaveLength(6);
    expect(h.batchCalls(HOST_A)[5]).toEqual(
      hostA
        .slice(
          2 * GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
          3 * GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
        )
        .map((w) => w.id),
    );

    scrollList(reopened, endScroll);
    await expectModel(reopened, "b-005", "DeepSeek V4.1 Flash");
    expect(h.batchCalls(HOST_B)).toHaveLength(2);
  });

  it("names the model of a worker on Claude's default from the id it runs", async () => {
    const h = createHarness([HOST_A], () => settings("claude", "default"));
    const working = makeWorkers("d", 1, { harnessId: "claude" });
    h.renderLine({ working, failed: [] }, "working");
    await expectModel(listEl("working"), "d-000", "Default (Opus 5.6)");
  });

  it("activates only remaining direct-mode chunks when an open list shrinks", async () => {
    const all = makeWorkers("s", 520, { harnessId: "codex" });
    const h = createHarness([HOST_A], () => settings("codex", "gpt-6.3-astra"));
    h.renderLine({ working: all, failed: [] }, "working");
    const list = listEl("working");
    await expectModel(list, "s-000", "GPT-6.3-Astra");
    expect(h.batchCalls(HOST_A)).toEqual([
      all.slice(0, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS).map((w) => w.id),
    ]);

    h.renderLine({ working: all.slice(0, THRESHOLD), failed: [] }, "working");
    await expectModel(list, "s-063", "GPT-6.3-Astra");
    expect(h.batchCalls(HOST_A)).toEqual([
      all.slice(0, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS).map((w) => w.id),
      all
        .slice(
          GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
          2 * GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
        )
        .map((w) => w.id),
    ]);
  });

  it("resets scroll and chunk scope on scrolled list switch", async () => {
    const user = userEvent.setup();
    const sharedId = "shared-000";
    const mk = (prefix: string, over: Partial<CourierWorker>) => {
      const base = makeWorkers(prefix, 180, over);
      return [
        base[0],
        courierWorker(sharedId, { hostId: HOST_A, ...over }),
        ...base.slice(2),
      ];
    };
    const working = mk("work", { harnessId: "codex" });
    const failed = mk("fail", {
      harnessId: "claude",
      activity: null,
      failed: true,
    });
    let sharedSet: ChatRunSettings | null = settings("codex", "gpt-6.3-astra");
    const h = createHarness([HOST_A], (id) => {
      if (id === sharedId) return sharedSet;
      if (id.startsWith("fail-")) return settings("claude", "opus");
      return settings("codex", "gpt-6.3-astra");
    });
    h.renderLine({ working, failed }, "working");

    const workingList = listEl("working");
    await expectModel(workingList, sharedId, "GPT-6.3-Astra");
    scrollList(workingList, 115 * FINE_PX);
    await expectModel(workingList, "work-110", "GPT-6.3-Astra");

    const before = h.batchCalls(HOST_A).length;
    const failedDeferred = openDeferred();
    h.gates.batch = async (ids) => {
      if (ids.some((id) => id.startsWith("fail-"))) {
        await failedDeferred.promise;
      }
    };
    sharedSet = null;

    try {
      await user.click(screen.getByRole("button", { name: "180 failed" }));
      const failedList = listEl("failed");
      expect(failedList.scrollTop).toBe(0);
      expectRows(failedList, ["fail-000"], ["work-000"]);
      expect(modelText(failedList, sharedId)).toBeNull();
      expect(h.batchCalls(HOST_A).slice(before)).toEqual([
        failed.slice(0, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS).map((w) => w.id),
      ]);

      failedDeferred.resolve();
      h.gates.batch = null;
      await expectModel(failedList, "fail-000", "Claude Opus 5.5");
      expect(modelText(failedList, sharedId)).toBeNull();

      sharedSet = settings("grok", "grok-4.7");
      await user.click(
        screen.getByRole("button", { name: "Workers, 180 working" }),
      );
      const reopened = listEl("working");
      expect(reopened.scrollTop).toBe(0);
      await expectModel(reopened, sharedId, "Grok 4.7");
      await expectModel(reopened, "work-000", "GPT-6.3-Astra");
      expect(queryRow(reopened, "fail-000")).toBeNull();
    } finally {
      failedDeferred.resolve();
    }
  });
});

describe("focus retention, Tab neighbor pinning, and DnD Escape guard", () => {
  it("pins focus past overscan and yields Escape during DnD", async () => {
    const user = userEvent.setup();
    const workers = makeWorkers("w", 180, { harnessId: null }).map((w, i) => {
      if (i === 4) return { ...w, pendingMove: true, hostId: "host-offline" };
      if (i === 6) return { ...w, pendingMove: true };
      return w;
    });
    createHarness([HOST_A], () => null).renderLine(
      { working: workers, failed: [] },
      null,
    );
    const chip = screen.getByRole("button", { name: "Workers, 180 working" });
    await user.click(chip);
    const list = listEl("working");

    act(() => {
      rowBtn(rowById(list, "w-002"), "stop").focus();
    });
    await user.tab();
    const focused = rowBtn(rowById(list, "w-003"), "open");
    expect(document.activeElement).toBe(focused);

    scrollList(list, 100 * FINE_PX);
    expect(document.activeElement).toBe(focused);
    expectRows(list, ["w-003", "w-002", "w-005", "w-100"], ["w-004", "w-010"]);

    await user.tab();
    expect(document.activeElement).toBe(rowBtn(rowById(list, "w-003"), "stop"));
    await user.tab();
    expect(document.activeElement).toBe(rowBtn(rowById(list, "w-005"), "open"));
    expectRows(list, ["w-006"], ["w-002", "w-004", "w-007"]);

    await user.tab();
    expect(document.activeElement).toBe(rowBtn(rowById(list, "w-005"), "stop"));
    await user.tab();
    expect(document.activeElement).toBe(rowBtn(rowById(list, "w-006"), "stop"));
    expectRows(list, ["w-007"], ["w-003"]);
    await user.tab();
    expect(document.activeElement).toBe(rowBtn(rowById(list, "w-007"), "open"));

    await user.tab({ shift: true });
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    const refocused = rowBtn(rowById(list, "w-003"), "open");
    expect(document.activeElement).toBe(refocused);
    expect(queryRow(list, "w-002")).not.toBeNull();

    act(() => {
      useEpicDndStore.getState().canvasDragStarted(
        {
          kind: ARTIFACT_TAB_DND_TYPE,
          epicId: EPIC_ID,
          viewTabId: "view-tab-1",
          sourceGroupId: "group-1",
          tabId: "tile-1",
          isPreview: false,
        },
        null,
      );
    });
    await user.keyboard("{Escape}");
    expect(screen.getByRole("group", { name: "Workers working" })).toBe(list);
    expect(document.activeElement).toBe(refocused);

    act(() => {
      useEpicDndStore.getState().dragEnded();
    });
    expect(useEpicDndStore.getState().activeSource).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it("skips a long disabled pending-move run beyond overscan without hidden buttons", async () => {
    const user = userEvent.setup();
    const workers = makeWorkers("d", 180, { harnessId: null }).map((w, i) => {
      if (i === 4) return { ...w, pendingMove: true, hostId: HOST_A };
      if (i >= 5 && i <= 93) {
        return {
          ...w,
          pendingMove: true,
          hostId: i % 2 === 0 ? "host-offline-a" : "host-offline-b",
        };
      }
      if (i === 94) return { ...w, pendingMove: true, hostId: HOST_B };
      return w;
    });
    const h = createHarness([HOST_A, HOST_B], () => null);
    const stop4Deferred = openDeferred();
    h.gates.stop = async (id) => {
      if (id === "d-004") await stop4Deferred.promise;
    };
    try {
      h.renderLine({ working: workers, failed: [] }, "working");
      const list = listEl("working");
      await h.waitForDirList(1);

      await user.click(rowBtn(rowById(list, "d-004"), "stop"));
      await h.waitForStopCall(1);
      expect(rowBtn(rowById(list, "d-004"), "stop").disabled).toBe(true);

      act(() => {
        rowBtn(rowById(list, "d-003"), "open").focus();
      });
      scrollList(list, 140 * FINE_PX);
      expect(document.activeElement).toBe(
        rowBtn(rowById(list, "d-003"), "open"),
      );
      expectRows(
        list,
        ["d-002", "d-003", "d-094", "d-140"],
        ["d-004", "d-005", "d-050", "d-093", "d-095"],
      );
      expect(list.querySelectorAll("[hidden]")).toHaveLength(0);
      expect(list.querySelectorAll("button").length).toBeLessThanOrEqual(65);

      await user.tab();
      expect(document.activeElement).toBe(
        rowBtn(rowById(list, "d-003"), "stop"),
      );
      await user.tab();
      expect(document.activeElement).toBe(
        rowBtn(rowById(list, "d-094"), "stop"),
      );
      expectRows(
        list,
        ["d-003", "d-094", "d-095"],
        ["d-004", "d-050", "d-093"],
      );
      expect(list.querySelectorAll("[hidden]")).toHaveLength(0);

      await user.tab();
      expect(document.activeElement).toBe(
        rowBtn(rowById(list, "d-095"), "open"),
      );

      await user.tab({ shift: true });
      expect(document.activeElement).toBe(
        rowBtn(rowById(list, "d-094"), "stop"),
      );
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(
        rowBtn(rowById(list, "d-003"), "stop"),
      );
    } finally {
      stop4Deferred.resolve();
    }
  });

  it("preserves focused DOM node, scrollTop, and settings batches when pendingMove toggles", async () => {
    const baseWorkers = makeWorkers("t", 180, { harnessId: "codex" });
    const h = createHarness([HOST_A], () => settings("codex", "gpt-6.3-astra"));
    h.renderLine({ working: baseWorkers, failed: [] }, "working");
    const list = listEl("working");
    await expectModel(list, "t-000", "GPT-6.3-Astra");

    const targetScroll = 105 * FINE_PX;
    scrollList(list, targetScroll);
    await expectModel(list, "t-110", "GPT-6.3-Astra");
    const batchesBefore = h.batchCalls(HOST_A).length;
    expect(batchesBefore).toBeGreaterThanOrEqual(2);

    const focusedButton = rowBtn(rowById(list, "t-110"), "open");
    act(() => {
      focusedButton.focus();
    });
    expect(document.activeElement).toBe(focusedButton);
    expect(list.scrollTop).toBe(targetScroll);

    const withPendingMove = baseWorkers.map((w, i) =>
      i === 12 ? { ...w, pendingMove: true } : w,
    );
    h.renderLine({ working: withPendingMove, failed: [] }, "working");
    expect(listEl("working")).toBe(list);
    expect(document.activeElement).toBe(focusedButton);
    expect(list.scrollTop).toBe(targetScroll);
    expect(h.batchCalls(HOST_A)).toHaveLength(batchesBefore);

    h.renderLine({ working: baseWorkers, failed: [] }, "working");
    expect(listEl("working")).toBe(list);
    expect(document.activeElement).toBe(focusedButton);
    expect(list.scrollTop).toBe(targetScroll);
    expect(h.batchCalls(HOST_A)).toHaveLength(batchesBefore);
  });
});

describe("coarse pointer and measured row heights", () => {
  it("uses 44px estimate for pointer: coarse cleanly", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string): MediaQueryList =>
        Object.defineProperty(realMatchMedia(query), "matches", {
          configurable: true,
          value: query === "(pointer: coarse)",
        }),
    );
    const total = 180;
    createHarness([HOST_A], () => null).renderLine(
      { working: makeWorkers("c", total, { harnessId: null }), failed: [] },
      "working",
    );
    await verifySteps(
      listEl("working"),
      [total, COARSE_PX, true, false],
      [
        [null, 9, 19, 1, "c-000", null],
        [90 * COARSE_PX, 9, 27, 2, "c-090", null],
        [total * COARSE_PX - VIEWPORT_PX, 9, 19, 1, "c-179", null],
      ],
    );
  });

  it("adapts windowing when offsetHeight measures 60px rows", async () => {
    const desc = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement): number {
        if (this.hasAttribute("data-worker-id")) return TALL_PX;
        if (this.hasAttribute("data-worker-list")) return VIEWPORT_PX;
        return 0;
      },
    });
    restoreOffsetHeight = () => {
      if (desc === undefined) {
        Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
        return;
      }
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", desc);
    };

    const originalRo = globalThis.ResizeObserver;
    const seen = new WeakSet<Element>();
    class TallRowResizeObserver implements ResizeObserver {
      private readonly callback: ResizeObserverCallback;
      private readonly targets = new Set<Element>();
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element): void {
        if (!this.targets.has(target)) this.targets.add(target);
        if (!target.hasAttribute("data-worker-id") || seen.has(target)) return;
        seen.add(target);
        const entry: ResizeObserverEntry = {
          target,
          contentRect: target.getBoundingClientRect(),
          borderBoxSize: [{ blockSize: TALL_PX, inlineSize: 320 }],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        };
        queueMicrotask(() => {
          if (this.targets.has(target)) this.callback([entry], this);
        });
      }
      unobserve(target: Element): void {
        this.targets.delete(target);
      }
      disconnect(): void {
        this.targets.clear();
      }
    }
    globalThis.ResizeObserver = TallRowResizeObserver;
    restoreResizeObserver = () => {
      globalThis.ResizeObserver = originalRo;
    };

    const total = 180;
    createHarness([HOST_A], () => null).renderLine(
      { working: makeWorkers("m", total, { harnessId: null }), failed: [] },
      "working",
    );
    await verifySteps(
      listEl("working"),
      [total, TALL_PX, false, true],
      [
        [null, 6, 17, 1, "m-000", null],
        [3_000, 6, 26, 2, null, null],
        [total * TALL_PX, 6, 17, 1, "m-179", null],
      ],
    );
  });
});
