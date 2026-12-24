// The Allowed tab against a real host client: the list and remove calls are
// answered by a mock messenger, so what is asserted is what reaches the host
// and what the person sees. The scope is the REAL `usePersonalHostScope`.
import "../../../../../../__tests__/test-browser-apis";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  PermissionAllow,
  PermissionAllowsListResponse,
  PermissionAllowsRemoveRequest,
  PermissionAllowsRemoveResponse,
  PermissionAllowsRemoveRuleRequest,
} from "@traycer/protocol/host/permission-allows/contracts";
import { serveComputer } from "@/lib/host/test-support/serving-computer";
import { AllowedTab } from "@/components/settings/panels/permissions/allowed-tab";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { ChatSearchTask } from "@/lib/chat-search/chat-search-results";
import { RunnerHostProvider } from "@/providers/runner-host-provider";

const hostMock = vi.hoisted(
  (): { client: unknown; binding: { readonly auth: unknown } | null } => ({
    client: null,
    binding: null,
  }),
);
const listedTasks = vi.hoisted(
  (): { current: ReadonlyMap<string, ChatSearchTask> } => ({
    current: new Map(),
  }),
);
const viewer = vi.hoisted((): { current: string } => ({ current: "user-me" }));
const navigateMock = vi.hoisted(() => vi.fn());
const openResultMock = vi.hoisted(() => vi.fn());
const closeModalMock = vi.hoisted(() => vi.fn());
const toastFromHostError = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/host/use-addressable-host-id", async () => {
  const { mockLocalHostEntry: entry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return { useAddressableHostId: () => entry.hostId };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => hostMock.client,
  useHostBinding: () => hostMock.binding,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => viewer.current,
}));
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { mockLocalHostEntry: entry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  const options = hostOptionsFixture({
    hosts: [
      hostScopeOptionFixture({ hostId: entry.hostId, name: "Studio Mac" }),
    ],
  });
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
vi.mock("@/hooks/chats/use-chat-search-tasks", () => ({
  useChatSearchTasks: () => listedTasks.current,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigateMock,
}));
vi.mock("@/lib/chat-search/open-chat-search-result", () => ({
  openChatSearchResult: openResultMock,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ close: closeModalMock }),
}));
vi.mock("@/lib/host-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host-error-toast")>()),
  toastFromHostError,
}));

const BOTH_METHODS = [
  "permissionAllows.list",
  "permissionAllows.remove",
  "permissionAllows.removeRule",
];
const REMOVED_LINE = "Removed. The agent may ask you next time.";
const ROOT_TASK = "task-1";
const BOT_TASK = "bot_01ARZ3NDEKTSV4RRFFQ69G5FAV";

type ChatAllow = Extract<PermissionAllow, { kind: "chat" }>;
type RuleAllow = Extract<PermissionAllow, { kind: "rule" }>;

function rule(overrides: Partial<RuleAllow>): RuleAllow {
  return {
    kind: "rule",
    ruleId: "rule-1",
    repo: "/Users/me/code/traycer",
    subject: { kind: "command", command: "bun run lint" },
    allowedAt: new Date().toISOString(),
    ...overrides,
  };
}

function allow(overrides: Partial<ChatAllow>): ChatAllow {
  return {
    kind: "chat",
    requestId: "req-1",
    taskId: ROOT_TASK,
    chatId: "chat-1",
    chatTitle: "Fix the build",
    subject: { kind: "command", command: "git push origin main" },
    allowedAt: new Date().toISOString(),
    always: false,
    alsoCovers: 0,
    fromAgentChat: false,
    ...overrides,
  };
}

function answer(
  allows: ReadonlyArray<PermissionAllow>,
  complete: boolean,
): PermissionAllowsListResponse {
  return { allows: [...allows], complete };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: HostRpcError) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: HostRpcError) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function failure(method: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "The host refused.",
    requestId: "req-failed",
    method,
    fatalDetails: null,
  });
}

interface Page {
  readonly lists: { count: number };
  readonly removes: Array<PermissionAllowsRemoveRequest>;
  readonly ruleRemoves: Array<PermissionAllowsRemoveRuleRequest>;
  readonly rerender: () => void;
}

interface PageOptions {
  readonly negotiated: ReadonlyArray<string>;
  readonly list: () => Promise<PermissionAllowsListResponse>;
  readonly remove: () => Promise<PermissionAllowsRemoveResponse>;
  readonly onViewRules: (() => void) | null;
}

function renderPage(options: PageOptions): Page {
  const tree = (client: QueryClient, host: MockRunnerHost): ReactNode => (
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={host}>
        <AllowedTab onViewRules={options.onViewRules} />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const page: Page = {
    lists: { count: 0 },
    removes: [],
    ruleRemoves: [],
    rerender: () => undefined,
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-allowed",
    handlers: {
      "permissionAllows.list": () => {
        page.lists.count += 1;
        return options.list();
      },
      "permissionAllows.remove": (request) => {
        page.removes.push(request);
        return options.remove();
      },
      "permissionAllows.removeRule": (request) => {
        page.ruleRemoves.push(request);
        return options.remove();
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    messenger,
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  hostMock.client = spine.createRequester(mockLocalHostEntry);
  hostMock.binding = { auth: null };
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, options.negotiated);
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const { rerender } = render(tree(queryClient, runnerHost));
  return {
    ...page,
    rerender: () => rerender(tree(queryClient, runnerHost)),
  };
}

function renderWith(
  allows: ReadonlyArray<PermissionAllow>,
  complete: boolean,
  remove: () => Promise<PermissionAllowsRemoveResponse>,
): Page {
  return renderPage({
    negotiated: BOTH_METHODS,
    list: () => Promise.resolve(answer(allows, complete)),
    remove,
    onViewRules: null,
  });
}

/**
 * Moves the faked clock, then lets the host's answer land: it crosses one real
 * macrotask, which the faked clock does not run and Testing Library's waiters
 * cannot wait out while the clock is faked.
 */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
}

const neverRemoved = (): Promise<PermissionAllowsRemoveResponse> =>
  Promise.resolve({ removed: true });

beforeEach(() => {
  serveComputer(mockLocalHostEntry.hostId);
  viewer.current = "user-me";
  listedTasks.current = new Map();
  navigateMock.mockReset();
  openResultMock.mockReset();
  closeModalMock.mockReset();
  toastFromHostError.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  resetNegotiatedManifests();
  hostMock.client = null;
  hostMock.binding = null;
});

describe("<AllowedTab />", () => {
  it("says the host is too old, and reads nothing, when it lacks permissionAllows.list", async () => {
    const page = renderPage({
      negotiated: [],
      list: () => Promise.resolve(answer([], true)),
      remove: neverRemoved,
      onViewRules: null,
    });

    const line = await screen.findByTestId("auto-mode-unsupported");
    expect(line.textContent).toBe(
      "This host doesn't list allowed actions yet. Update it to see and remove them.",
    );
    expect(page.lists.count).toBe(0);
  });

  it("shows the failure notice and no table when the read fails", async () => {
    renderPage({
      negotiated: BOTH_METHODS,
      list: () => Promise.reject(failure("permissionAllows.list")),
      remove: neverRemoved,
      onViewRules: null,
    });

    expect(
      await screen.findByText(
        "Couldn't read what's allowed on this host. Reopen Settings to try again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says there are no saved approvals, with no table and no button without a Rules tab", async () => {
    renderWith([], true, neverRemoved);

    expect(
      await screen.findByText(
        "No saved approvals for this host. Auto mode also uses built-in rules.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/Still checking/)).toBeNull();
    expect(screen.queryByRole("button", { name: "View rules" })).toBeNull();
  });

  it("opens the rules from the empty list", async () => {
    const onViewRules = vi.fn();
    renderPage({
      negotiated: BOTH_METHODS,
      list: () => Promise.resolve(answer([], true)),
      remove: neverRemoved,
      onViewRules,
    });

    fireEvent.click(await screen.findByRole("button", { name: "View rules" }));

    expect(onViewRules).toHaveBeenCalledOnce();
  });

  it("keeps re-reading while the host is still filling, and stops once it says complete", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // The cache tells its observers on a timer by default; on the faked clock
    // that would wait for the test to move it.
    notifyManager.setScheduler(queueMicrotask);
    const reads = [
      answer([], false),
      answer([allow({ requestId: "req-a" })], false),
      answer([allow({ requestId: "req-a" })], true),
    ];
    let next = 0;
    const page = renderPage({
      negotiated: BOTH_METHODS,
      list: () => Promise.resolve(reads[next++]),
      remove: neverRemoved,
      onViewRules: null,
    });

    await advance(0);
    expect(
      screen.getByText(/Still checking this host's conversations/),
    ).toBeTruthy();
    expect(page.lists.count).toBe(1);

    await advance(3_000);
    expect(page.lists.count).toBe(2);
    expect(
      screen.getByText(/Still checking this host's conversations/),
    ).toBeTruthy();
    expect(screen.getByText("git push origin main")).toBeTruthy();

    await advance(3_000);
    expect(page.lists.count).toBe(3);
    expect(screen.queryByText(/Still checking/)).toBeNull();

    await advance(30_000);
    expect(page.lists.count).toBe(3);
  });

  it("shows another viewer on the same host none of the first viewer's rows", async () => {
    const second = deferred<PermissionAllowsListResponse>();
    let reads = 0;
    const page = renderPage({
      negotiated: BOTH_METHODS,
      list: () =>
        ++reads === 1
          ? Promise.resolve(answer([allow({})], true))
          : second.promise,
      remove: neverRemoved,
      onViewRules: null,
    });
    expect(await screen.findByText("git push origin main")).toBeTruthy();

    viewer.current = "user-other";
    page.rerender();

    await waitFor(() => expect(page.lists.count).toBe(2));
    expect(screen.queryByText("git push origin main")).toBeNull();
    act(() => {
      second.resolve(answer([], true));
    });
    expect(
      await screen.findByText(
        "No saved approvals for this host. Auto mode also uses built-in rules.",
      ),
    ).toBeTruthy();
  });

  it("does not schedule another read after one fails while the host is still filling", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    notifyManager.setScheduler(queueMicrotask);
    let next = 0;
    const page = renderPage({
      negotiated: BOTH_METHODS,
      list: () =>
        next++ === 0
          ? Promise.resolve(answer([], false))
          : Promise.reject(failure("permissionAllows.list")),
      remove: neverRemoved,
      onViewRules: null,
    });

    await advance(0);
    await advance(3_000);
    expect(page.lists.count).toBe(2);

    await advance(30_000);
    expect(page.lists.count).toBe(2);
  });

  it("shows the read failure, not the checking line, when a re-read fails while the host is still filling", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    notifyManager.setScheduler(queueMicrotask);
    let next = 0;
    renderPage({
      negotiated: BOTH_METHODS,
      list: () =>
        next++ === 0
          ? Promise.resolve(answer([allow({ requestId: "req-a" })], false))
          : Promise.reject(failure("permissionAllows.list")),
      remove: neverRemoved,
      onViewRules: null,
    });

    await advance(0);
    expect(
      screen.getByText(/Still checking this host's conversations/),
    ).toBeTruthy();

    await advance(3_000);
    expect(
      screen.getByText(
        "Couldn't read what's allowed on this host. Reopen Settings to try again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Still checking/)).toBeNull();
    expect(screen.getByText("git push origin main")).toBeTruthy();
  });

  describe("rows", () => {
    it.each<{
      readonly name: string;
      readonly allow: PermissionAllow;
      readonly present: ReadonlyArray<string>;
      readonly absent: ReadonlyArray<string>;
    }>([
      {
        name: "a command",
        allow: allow({
          subject: { kind: "command", command: "bun run build" },
        }),
        present: ["Command", "bun run build", "Fix the build"],
        absent: ["Always allowed", "Also covers"],
      },
      {
        name: "an edit of several paths",
        allow: allow({
          subject: { kind: "edit", paths: ["a.ts", "b.ts", "c.ts"] },
        }),
        present: ["Edit", "a.ts, b.ts and c.ts"],
        absent: [],
      },
      {
        name: "a tool with a summary",
        allow: allow({
          subject: {
            kind: "tool",
            toolName: "WebFetch",
            inputSummary: "https://example.com",
          },
        }),
        present: ["WebFetch", "https://example.com"],
        absent: ["Command"],
      },
      {
        name: "an always-allowed row",
        allow: allow({ always: true }),
        present: [
          "Always allowed",
          "Removing it here doesn't change your saved rules.",
        ],
        absent: [],
      },
      {
        name: "a conversation with started agents",
        allow: allow({ alsoCovers: 3 }),
        present: ["Also covers the agents working with it, now and later."],
        absent: [],
      },
      {
        name: "an agent's own conversation",
        allow: allow({ alsoCovers: 2, fromAgentChat: true }),
        present: [
          "Also covers the conversation that started this agent and all its agents, now and later.",
        ],
        absent: ["agents working with it"],
      },
      {
        name: "an empty title",
        allow: allow({ chatTitle: "" }),
        present: ["Untitled conversation"],
        absent: [],
      },
      {
        name: "a known task name",
        allow: allow({ taskId: "task-known" }),
        present: ["Release train"],
        absent: [],
      },
      {
        name: "an unknown task name",
        allow: allow({ taskId: "task-unknown" }),
        present: ["Fix the build"],
        absent: ["Release train"],
      },
      {
        name: "a chat allow in a folder",
        allow: allow({ place: { kind: "folder", rel: "src/api" } }),
        present: ["In src/api"],
        absent: [],
      },
      {
        name: "a chat allow whose agent names no folder",
        allow: allow({ place: { kind: "anywhere" } }),
        present: ["In this conversation only"],
        absent: ["Anywhere"],
      },
      {
        name: "a rule at the repo root",
        allow: rule({ place: { kind: "folder", rel: "" } }),
        present: [
          "Always allowed",
          "bun run lint",
          "In the repo root",
          "Every conversation in traycer",
        ],
        absent: ["/Users/me", "saved rules"],
      },
      {
        name: "a rule whose agent names no folder",
        allow: rule({ place: { kind: "anywhere" } }),
        present: ["Anywhere in this repo"],
        absent: ["this conversation only"],
      },
      {
        name: "a rule outside every worktree",
        allow: rule({ place: { kind: "path", path: "/tmp/scratch" } }),
        present: ["In /tmp/scratch"],
        absent: [],
      },
      {
        name: "a synced rule, by its whole repository address",
        allow: rule({ repo: "github.com/traycerai/traycer", synced: true }),
        present: [
          "Every conversation in github.com/traycerai/traycer",
          "On all your computers",
        ],
        absent: ["This computer only"],
      },
      {
        name: "a rule kept on this computer only",
        allow: rule({ synced: false }),
        present: ["Every conversation in traycer", "This computer only"],
        absent: ["On all your computers", "/Users/me"],
      },
      {
        name: "a rule from a host that cannot say where it applies",
        allow: rule({}),
        present: ["Every conversation in traycer"],
        absent: ["On all your computers", "This computer only"],
      },
    ])("renders $name", async ({ allow: row, present, absent }) => {
      listedTasks.current = new Map([
        [
          "task-known",
          { title: "Release train", kind: null, appearance: null },
        ],
      ]);
      renderWith([row], true, neverRemoved);

      const table = await screen.findByRole("table");
      for (const text of present) {
        expect(within(table).getByText(text)).toBeTruthy();
      }
      for (const text of absent) {
        expect(within(table).queryByText(new RegExp(text))).toBeNull();
      }
    });

    it("renders a bot's conversation as a plain title with no link and no task name", async () => {
      listedTasks.current = new Map([
        [BOT_TASK, { title: "Nightly bot", kind: null, appearance: null }],
      ]);
      renderWith([allow({ taskId: BOT_TASK })], true, neverRemoved);

      const table = await screen.findByRole("table");
      expect(within(table).getByText("Fix the build")).toBeTruthy();
      expect(
        within(table).queryByRole("button", { name: "Fix the build" }),
      ).toBeNull();
      expect(within(table).queryByText("Nightly bot")).toBeNull();
    });
  });

  it("opens the conversation when its title is clicked", async () => {
    renderWith(
      [allow({ taskId: "task-9", chatId: "chat-9" })],
      true,
      neverRemoved,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Fix the build" }),
    );

    expect(closeModalMock).toHaveBeenCalledTimes(1);
    expect(openResultMock).toHaveBeenCalledTimes(1);
    expect(openResultMock.mock.calls[0][1]).toEqual({
      hostId: mockLocalHostEntry.hostId,
      epicId: "task-9",
      chatId: "chat-9",
      messageId: null,
    });
  });

  describe("Remove", () => {
    function twoRows(): ReadonlyArray<PermissionAllow> {
      return [
        allow({
          requestId: "req-keep",
          subject: { kind: "command", command: "ls" },
        }),
        allow({
          requestId: "req-gone",
          taskId: "task-2",
          chatId: "chat-2",
          subject: { kind: "command", command: "rm -rf build" },
        }),
      ];
    }

    it("sends the row's ids, holds the button until the list is re-read, then drops the row and says so", async () => {
      const removeCall = deferred<PermissionAllowsRemoveResponse>();
      let remaining = twoRows();
      const page = renderPage({
        negotiated: BOTH_METHODS,
        list: () => Promise.resolve(answer(remaining, true)),
        remove: () => removeCall.promise,
        onViewRules: null,
      });
      const button = await screen.findByRole("button", {
        name: "Remove: rm -rf build",
      });

      fireEvent.click(button);

      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
      expect(page.removes).toEqual([
        { taskId: "task-2", chatId: "chat-2", requestId: "req-gone" },
      ]);

      remaining = [twoRows()[0]];
      act(() => {
        removeCall.resolve({ removed: true });
      });

      const note = await screen.findByText(REMOVED_LINE);
      expect(note.getAttribute("role")).toBe("status");
      expect(page.lists.count).toBe(2);
      expect(screen.queryByText("rm -rf build")).toBeNull();
      expect(screen.getByText("ls")).toBeTruthy();
    });

    it("offers no Remove on a host that lists allows without the method to remove one", async () => {
      const page = renderWith(twoRows(), true, neverRemoved);
      act(() => {
        recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
          "permissionAllows.list",
        ]);
      });

      const button = await screen.findByRole("button", {
        name: "Remove: rm -rf build",
      });
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
      fireEvent.click(button);
      expect(page.removes).toEqual([]);
    });
    it("shows no removed note, and re-reads the list, when the host says nothing was removed", async () => {
      const page = renderPage({
        negotiated: BOTH_METHODS,
        list: () => Promise.resolve(answer(twoRows(), true)),
        remove: () => Promise.resolve({ removed: false }),
        onViewRules: null,
      });
      const button = await screen.findByRole("button", {
        name: "Remove: rm -rf build",
      });

      fireEvent.click(button);

      await waitFor(() => expect(page.lists.count).toBe(2));
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
      expect(page.removes).toHaveLength(1);
      expect(screen.queryByText(/^Removed/)).toBeNull();
    });

    it("moves keyboard focus to the removed note", async () => {
      renderWith(twoRows(), true, neverRemoved);

      fireEvent.click(
        await screen.findByRole("button", { name: "Remove: rm -rf build" }),
      );

      const note = await screen.findByText(REMOVED_LINE);
      expect(document.activeElement).toBe(note);
    });

    it("says a rule may still allow it when an always-allowed row is removed", async () => {
      renderWith([allow({ always: true })], true, neverRemoved);

      fireEvent.click(await screen.findByRole("button", { name: /^Remove: / }));

      expect(
        await screen.findByText(
          "Removed from this conversation. A rule you saved may still allow it.",
        ),
      ).toBeTruthy();
    });

    it("offers no Remove, and says why, on a host that lists allows but cannot remove them", async () => {
      const page = renderPage({
        negotiated: ["permissionAllows.list"],
        list: () => Promise.resolve(answer(twoRows(), true)),
        remove: neverRemoved,
        onViewRules: null,
      });

      const button = await screen.findByRole("button", {
        name: "Remove: rm -rf build",
      });
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(
        screen.getByText(
          "This host can't remove allowed actions. Update it to remove them.",
        ),
      ).toBeTruthy();
      fireEvent.click(button);
      expect(page.removes).toEqual([]);
    });

    it("removes a rule by its id, drops the row and says the agent may ask again", async () => {
      let remaining: ReadonlyArray<PermissionAllow> = [rule({}), allow({})];
      const page = renderPage({
        negotiated: BOTH_METHODS,
        list: () => Promise.resolve(answer(remaining, true)),
        remove: () => {
          remaining = [allow({})];
          return Promise.resolve({ removed: true });
        },
        onViewRules: null,
      });

      fireEvent.click(
        await screen.findByRole("button", { name: "Remove: bun run lint" }),
      );

      expect(await screen.findByText(REMOVED_LINE)).toBeTruthy();
      expect(page.ruleRemoves).toEqual([{ ruleId: "rule-1" }]);
      expect(page.removes).toEqual([]);
      expect(screen.queryByText("bun run lint")).toBeNull();
      expect(screen.getByText("git push origin main")).toBeTruthy();
    });

    it("removes a synced rule by its id", async () => {
      const page = renderPage({
        negotiated: BOTH_METHODS,
        list: () =>
          Promise.resolve(
            answer(
              [
                rule({
                  ruleId: "rule-synced",
                  repo: "github.com/traycerai/traycer",
                  synced: true,
                }),
              ],
              true,
            ),
          ),
        remove: () => Promise.resolve({ removed: true }),
        onViewRules: null,
      });

      fireEvent.click(
        await screen.findByRole("button", { name: "Remove: bun run lint" }),
      );

      expect(await screen.findByText(REMOVED_LINE)).toBeTruthy();
      expect(page.ruleRemoves).toEqual([{ ruleId: "rule-synced" }]);
    });

    it("hides Remove on a rule row when the host cannot remove rules", async () => {
      renderPage({
        negotiated: ["permissionAllows.list", "permissionAllows.remove"],
        list: () => Promise.resolve(answer([rule({}), allow({})], true)),
        remove: neverRemoved,
        onViewRules: null,
      });

      expect(
        await screen.findByRole("button", {
          name: "Remove: git push origin main",
        }),
      ).toBeTruthy();
      expect(screen.getByText("bun run lint")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Remove: bun run lint" }),
      ).toBeNull();
    });

    it("keeps the row, reports the failure and shows no removed note when the host refuses", async () => {
      const page = renderPage({
        negotiated: BOTH_METHODS,
        list: () => Promise.resolve(answer(twoRows(), true)),
        remove: () => Promise.reject(failure("permissionAllows.remove")),
        onViewRules: null,
      });

      fireEvent.click(
        await screen.findByRole("button", { name: "Remove: rm -rf build" }),
      );

      await waitFor(() => expect(toastFromHostError).toHaveBeenCalledTimes(1));
      expect(toastFromHostError.mock.calls[0][1]).toBe(
        "Couldn't remove the allowed action.",
      );
      expect(screen.getByText("rm -rf build")).toBeTruthy();
      expect(screen.queryByText(REMOVED_LINE)).toBeNull();
      await waitFor(() => expect(page.lists.count).toBe(2));
      expect(screen.getByText("rm -rf build")).toBeTruthy();
    });

    it("drops a synced rule the host stopped itself when its removal fails", async () => {
      let remaining: ReadonlyArray<PermissionAllow> = [
        rule({
          ruleId: "rule-synced",
          repo: "github.com/traycerai/traycer",
          synced: true,
        }),
      ];
      const page = renderPage({
        negotiated: BOTH_METHODS,
        list: () => Promise.resolve(answer(remaining, true)),
        remove: () => {
          remaining = [];
          return Promise.reject(failure("permissionAllows.removeRule"));
        },
        onViewRules: null,
      });

      fireEvent.click(
        await screen.findByRole("button", { name: "Remove: bun run lint" }),
      );

      await waitFor(() =>
        expect(screen.queryByText("bun run lint")).toBeNull(),
      );
      expect(page.ruleRemoves).toEqual([{ ruleId: "rule-synced" }]);
      expect(page.lists.count).toBe(2);
      expect(toastFromHostError).toHaveBeenCalledTimes(1);
      expect(toastFromHostError.mock.calls[0][1]).toBe(
        "Couldn't remove the allowed action.",
      );
      expect(screen.queryByText(REMOVED_LINE)).toBeNull();
    });
  });
});
