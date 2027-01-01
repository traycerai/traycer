import { foldUnicodeCi } from "@traycer/protocol/common/mysql-unicode-ci";
import type {
  TaskMove,
  TaskMovePlan,
  TaskMovePreviewResponse,
} from "@traycer/protocol/host/epic/task-move-cloud";
import type { TaskMovePreviewRead } from "@/hooks/task-move/use-task-move-calls";
import type { MoveChat } from "@/lib/task-move/task-move-facts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import type { MovePlaceLabel } from "@/lib/task-move/task-move-overview";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  moveDraftKey,
  taskMoveInstanceKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import {
  INITIAL_MOVE_CHOICES,
  type MoveInputs,
} from "@/lib/task-move/task-move-overview";
import {
  buildPreMoveSetup,
  type DestinationSecretsRead,
} from "@/lib/task-move/task-move-dependencies";
import {
  INPUTS,
  baseMove,
  MINI,
  LAPTOP,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { TaskMoveSetupDetailsView } from "../task-move-views";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  inputs: null as MoveInputs | null,
  source: { kind: "personal", name: "Personal" } as MovePlaceLabel | null,
  refreshDestinationSetup: vi.fn(),
  sourceAdminNames: [] as string[],
  targetAdminNames: [] as string[],
  targetAdmin: false,
  targetEditor: false,
  sourceCanEdit: false,
  removedHostIds: new Set<string>(),
  localNotInPersonal: false,
  sharingReachable: true,
  recheckingSources: false,
  readsLoading: false,
  pathname: "/",
  search: "",
  navigate: vi.fn(),
  activate: vi.fn(),
}));
const auth = {
  ...signalSource("user-me").auth,
  taskMove: harness.taskMove,
  chosenSignIn: () => ({
    userId: "user-me",
    identityGeneration: 1,
    accountGeneration: 1,
    sessionFamily: "fixture-session",
  }),
};

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => harness.navigate,
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string; readonly search: string };
    }) => unknown;
  }) =>
    options.select({
      location: { pathname: harness.pathname, search: harness.search },
    }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth }),
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: harness.activate,
}));
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: (section: string) => {
    harness.navigate(section);
    return true;
  },
  navigateToSettingsAnchor: (section: string, anchor: string) => {
    harness.navigate(section, anchor);
    return true;
  },
  closeSystemOverlay: vi.fn(),
}));
vi.mock("@/hooks/task-move/use-task-move-navigation", () => ({
  useTaskMoveNavigation: () => vi.fn(),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    useTaskPanelViewReachable: (view: string) =>
      view === "sharing" ? harness.sharingReachable : true,
  }),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: () => ({
    inputs: harness.inputs,
    source: harness.source,
    loading: harness.readsLoading,
    recheckingSources: harness.recheckingSources,
    failed: false,
    outsideOwner: false,
    refreshDestinationSetup: harness.refreshDestinationSetup,
    sourceAdminNames: harness.sourceAdminNames,
    targetAdminNames: harness.targetAdminNames,
    targetAdmin: harness.targetAdmin,
    targetEditor: harness.targetEditor,
    sourceCanEdit: harness.sourceCanEdit,
    removedHostIds: harness.removedHostIds,
    localNotInPersonal: harness.localNotInPersonal,
  }),
}));

const { TaskMoveDialogHost } = await import("../task-move-dialog");
let queryClient: QueryClient;

function reviewDialog() {
  return (
    <QueryClientProvider client={queryClient}>
      <TaskMoveDialogHost />
    </QueryClientProvider>
  );
}
function openReview() {
  useTaskMoveDialogStore.getState().openOverview({
    taskId: "task-1",
    taskTitle: "Checkout latency",
    environmentId: "env-acme",
    teamName: "Acme Platform",
  });
}

function mount() {
  const view = render(reviewDialog());
  openReview();
  return view;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  harness.inputs = {
    ...INPUTS,
    sources: INPUTS.sources.filter((source) => source.state === "ok"),
  };
  harness.source = { kind: "personal", name: "Personal" };
  harness.refreshDestinationSetup.mockReset();
  harness.refreshDestinationSetup.mockResolvedValue(true);
  harness.sourceAdminNames = [];
  harness.targetAdminNames = [];
  harness.targetAdmin = false;
  harness.targetEditor = false;
  harness.sourceCanEdit = false;
  harness.removedHostIds.clear();
  harness.localNotInPersonal = false;
  harness.sharingReachable = true;
  harness.recheckingSources = false;
  harness.readsLoading = false;
  harness.pathname = "/";
  harness.search = "";
  useSettingsEnvironmentPickStore.getState().setPick(null);
  harness.navigate.mockReset();
  harness.activate.mockReset();
  useTaskMoveSetupStore.setState((state) => ({
    ...state,
    records: new Map(),
    dismissedKeys: new Set(),
  }));
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  harness.taskMove.mockReset();
  harness.taskMove.mockImplementation((call) =>
    Promise.resolve(
      call.op === "preview"
        ? { kind: "preview", preview: harness.inputs?.preview ?? null }
        : { kind: "move", move: null, startsAllowed: true },
    ),
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useTaskMoveDialogStore.getState().reset();
  const setup = useTaskMoveSetupStore.getState();
  useTaskMoveSetupStore.setState({
    ...setup,
    records: new Map(),
    dismissedKeys: new Set(),
  });
});

// These inventories have at most one worker level. Match options before
// checking visibility, then check identities of the chats that would move.
function clashPreview(
  chats: readonly MoveChat[],
  plan: TaskMovePlan,
  held: ReadonlySet<string>,
): TaskMovePreviewResponse {
  const base = INPUTS.preview;
  if (!base) throw new Error("expected preview");
  const key = (id: string) => foldUnicodeCi(id, "collapse");
  const rows = chats.filter(
    (chat) => chat.ownerUserId !== INPUTS.environmentId,
  );
  const options = [
    ...plan.privateChatIds,
    ...plan.leaveChatIds,
    ...plan.cloudCopyChatIds,
  ];
  const clash = (chatId: string) => ({
    chatId,
    reason: "owner-clash" as const,
  });
  const ambiguous = options.filter(
    (id) => rows.filter((row) => key(row.chatId) === key(id)).length > 1,
  );
  if (ambiguous.length) return { ...base, blockingChats: ambiguous.map(clash) };
  const destinationIds = chats
    .filter((row) => row.ownerUserId === INPUTS.environmentId)
    .map((row) => row.chatId);
  const taken = new Set([...held, ...destinationIds].map(key));
  const ticked = new Set(plan.privateChatIds.map(key));
  const left = new Set(plan.leaveChatIds.map(key));
  const moving = new Set<string>();
  const blockingChats = [];
  for (const chat of rows) {
    const root =
      rows.find(
        (row) =>
          row.ownerUserId === chat.ownerUserId &&
          chat.parentChatId !== null &&
          key(row.chatId) === key(chat.parentChatId),
      ) ?? chat;
    const tickable = root.isPrivate && root.ownerUserId === INPUTS.viewerUserId;
    const moves =
      !left.has(key(root.chatId)) &&
      (!root.isPrivate || (tickable && ticked.has(key(root.chatId))));
    const id = key(chat.chatId);
    if (((moves || tickable) && taken.has(id)) || (moves && moving.has(id)))
      blockingChats.push(clash(chat.chatId));
    if (moves) moving.add(id);
  }
  return { ...base, blockingChats };
}

describe("task move review", () => {
  it("places the route above the review and the live choice count above the buttons", async () => {
    harness.inputs = INPUTS;
    mount();
    await screen.findByRole("combobox", { name: "Computer" });
    const dialog = screen.getByRole("dialog");
    const header = dialog.querySelector('[data-slot="dialog-header"]');
    const body = screen.getByTestId("task-move-overview");
    const strip = screen.getByTestId("task-move-choices-left");
    const footer = dialog.querySelector('[data-slot="dialog-footer"]');
    if (!header || !footer) throw new Error("Missing move dialog bands");
    expect(header.tagName).toBe("DIV");
    expect(footer.tagName).toBe("DIV");
    expect(screen.getByRole("heading").textContent).toBe(
      "Move “Checkout latency”",
    );
    expect(header.textContent).toContain("Personal");
    expect(header.textContent).toContain("Acme Platform");
    expect(
      header.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      body.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(strip.nextElementSibling).toBe(footer);
    expect(strip.getAttribute("aria-live")).toBe("polite");
    expect(strip.textContent).toBe("1 choice left");
    expect(
      Array.from(
        footer.querySelectorAll("button"),
        (button) => button.textContent,
      ),
    ).toEqual(["Cancel", "Move to Acme Platform"]);
  });

  it("renders mapped person, missing-owner, and loading route labels", async () => {
    harness.inputs = INPUTS;
    harness.source = { kind: "person", name: "Alex Rivera" };
    const view = mount();
    await screen.findByRole("combobox", { name: "Computer" });
    const header = screen
      .getByRole("dialog")
      .querySelector('[data-slot="dialog-header"]');
    expect(header?.textContent).toContain("Alex Rivera");
    expect(header?.textContent).toContain("Acme Platform");
    expect(
      Array.from(
        header?.querySelectorAll("[aria-hidden=true]") ?? [],
        (el) => el.textContent,
      ),
    ).toContain("A");

    harness.source = null;
    view.rerender(reviewDialog());
    expect(header?.textContent).not.toContain("Personal");

    harness.source = { kind: "loading" };
    view.rerender(reviewDialog());
    expect(header?.querySelector('[data-slot="skeleton"]')).toBeTruthy();
  });

  it("focuses the title on opening, Details and Back but preserves focus within a step", async () => {
    const user = userEvent.setup();
    harness.inputs = INPUTS;
    mount();
    const choice = await screen.findByRole("radio", {
      name: /Move last synced copy/,
    });
    expect(document.activeElement).toBe(screen.getByRole("heading"));
    await user.click(choice);
    expect(document.activeElement).toBe(choice);
    await user.click(screen.getByRole("button", { name: "Details" }));
    expect(document.activeElement).toBe(screen.getByRole("heading"));
    await user.click(screen.getByTestId("task-move-crumb"));
    expect(document.activeElement).toBe(screen.getByRole("heading"));
  });

  it("renders one review screen with the inline Computer select and no secret or OAuth editor", async () => {
    mount();
    expect(
      await screen.findByRole("combobox", { name: "Computer" }),
    ).toBeTruthy();
    expect(screen.getByTestId("task-move-overview")).toBeTruthy();
    expect(screen.queryByLabelText(/Add secret/i)).toBeNull();
    expect(screen.queryByLabelText(/OAuth/i)).toBeNull();
  });

  it("keeps a suspended sandbox selectable and says moving will not wake it", async () => {
    const currentInputs = harness.inputs;
    if (currentInputs === null) throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...currentInputs,
      targets: [
        {
          hostId: "sandbox-1",
          label: "Build sandbox",
          sandbox: true,
          providerIds: null,
          off: false,
          sandboxState: "suspended",
        },
      ],
    };
    mount();
    expect(await screen.findByText("Moving won’t wake it.")).toBeTruthy();
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("refreshes destination setup and keeps private choices through Details and Done", async () => {
    const user = userEvent.setup();
    harness.inputs = INPUTS;
    mount();
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    await user.click(await screen.findByText("Flame graph scratch"));
    await user.click(screen.getByRole("button", { name: "Details" }));
    await user.click(
      await screen.findByTestId("task-move-details-check-again"),
    );
    expect(harness.refreshDestinationSetup).toHaveBeenCalledTimes(1);
    await user.click(await screen.findByRole("button", { name: "Done" }));
    expect(document.activeElement).toBe(screen.getByRole("heading"));
    expect(
      useTaskMoveDialogStore
        .getState()
        .draftsByKey.get(moveDraftKey("task-1", "env-acme"))
        ?.privateTicked.has("c-scratch"),
    ).toBe(true);
  });

  it("uses the resolved team name in Details and the saved setup record", async () => {
    const user = userEvent.setup();
    if (!harness.inputs) throw new Error("expected loaded inputs");
    harness.inputs = { ...harness.inputs, teamName: "the team" };
    render(reviewDialog());
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: INPUTS.environmentId,
      teamName: "org-id-raw",
    });
    await user.click(await screen.findByRole("button", { name: "Details" }));
    expect
      .soft(screen.getByTestId("task-move-crumb").textContent)
      .toBe("Move to the team");
    expect
      .soft(screen.getByRole("dialog").textContent)
      .toContain("against the team");
    await user.click(screen.getByRole("button", { name: "Done" }));
    const start = screen.getByTestId("task-move-start");
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    const [record] = useTaskMoveSetupStore.getState().records.values();
    expect(record.destinationLabel).toBe("the team");
  });

  it("lowercases a missing reader name inside the access list", async () => {
    harness.inputs = {
      ...INPUTS,
      targets: [],
      collaborators: {
        ownerTeam: null,
        teams: [],
        flatRows: [],
        directUsers: [INPUTS.viewerUserId, "unknown"].map((userId) => ({
          key: userId,
          userId,
          displayName: userId,
          email: "",
          handle: "",
          avatarUrl: null,
          role: "owner" as const,
          accessSource: "direct-user" as const,
          teamId: null,
          teamName: null,
        })),
      },
    };
    mount();
    const blocker = await screen.findByTestId("task-move-blocker");
    expect(blocker.textContent).toContain("You and a member");
  });

  const clashCases = [
    // Kind, inventory order, initial answer
    ["root", "mine-first", null],
    ["root", "other-first", null],
    ["root", "other-first", "sync"],
    ["root", "mine-first", "leave"],
    ["worker", "mine-first", null],
    ["worker", "other-first", "sync"],
    ["hidden", "mine-first", null],
    ["held private", "mine-first", null],
    ["at target", "mine-first", null],
    ["at target leftover tick", "mine-first", null],
    ["private worker", "other-first", null],
  ] as const;

  function mountClash(
    kind: (typeof clashCases)[number][0] | "late twin",
    order: string,
    answer: "leave" | "sync" | null,
  ) {
    const workers = kind === "worker" || kind === "private worker";
    const mine = {
      ...INPUTS.chats[0],
      chatId: "CHAT-TWIN",
      title: "My bot",
      hostId: MINI,
      isPrivate: kind === "held private" || kind === "private worker",
    };
    const other = {
      ...INPUTS.chats[1],
      title: "Other bot",
      hostId: LAPTOP,
      ownerUserId: kind.startsWith("at target")
        ? INPUTS.environmentId
        : "user-priya",
      chatId: workers || kind === "held private" ? "other-root" : "chat-twin",
      isPrivate: kind === "hidden" || kind === "late twin",
    };
    const roots = order === "mine-first" ? [mine, other] : [other, mine];
    const chats = workers
      ? roots.flatMap((root) => [
          root,
          {
            ...root,
            chatId: root === mine ? "WORKER" : "worker",
            title: root.title + " helper",
            parentChatId: root.chatId,
            chatKind: "agent" as const,
          },
        ])
      : roots;
    const hidden: MoveChat[] = kind === "hidden" ? [other] : [];
    const extra = other.isPrivate ? [INPUTS.chats[3]] : [];
    harness.inputs = {
      ...INPUTS,
      chats: [
        ...chats.filter((chat) => chat !== other || !other.isPrivate),
        ...extra,
      ],
    };
    const held = new Set(kind === "held private" ? ["chat-twin"] : []);
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview" && harness.inputs) {
        const preview = clashPreview(
          [...harness.inputs.chats, ...hidden],
          call.body.plan,
          held,
        );
        return Promise.resolve({ kind: "preview", preview });
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const privateTicked = new Set<string>();
    if (mine.isPrivate || kind === "at target leftover tick")
      privateTicked.add(mine.chatId);
    if (kind === "hidden") privateTicked.add(INPUTS.chats[3].chatId);
    useTaskMoveDialogStore
      .getState()
      .setDraftChoices(moveDraftKey("task-1", INPUTS.environmentId), {
        ...INITIAL_MOVE_CHOICES,
        privateTicked,
        offline: answer ? { [mine.chatId]: answer } : {},
      });
    mount();
    return { mine, other, hidden, held };
  }

  function reopenAfterMakingPrivate(mine: MoveChat) {
    if (!harness.inputs) throw new Error("missing inputs");
    harness.inputs = {
      ...harness.inputs,
      chats: harness.inputs.chats.map((chat) =>
        chat === mine ? { ...chat, isPrivate: true } : chat,
      ),
    };
    openReview();
  }

  async function startClashMove(user: UserEvent): Promise<TaskMovePlan> {
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    const [call] =
      harness.taskMove.mock.calls.find(([request]) => request.op === "start") ??
      [];
    if (call?.op !== "start") throw new Error("move did not start");
    return call.body.plan;
  }

  it.each([
    "clean preview",
    "failed check",
    "different task",
    "different team",
  ])("offers Leave for a new destination clash after a %s", async (step) => {
    const user = userEvent.setup();
    const { mine, hidden, held } = mountClash("hidden", "mine-first", null);
    const check = async () => {
      await user.click(screen.getByRole("button", { name: "Check again" }));
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    };
    await user.click(
      await screen.findByRole("radio", { name: /Leave with me/ }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Take it back" }),
    );
    await screen.findByText("Make yours private");
    const twins = hidden.splice(0);
    if (step === "failed check") {
      harness.refreshDestinationSetup.mockResolvedValueOnce(false);
      await check();
      await screen.findByText("We couldn’t check this move");
      hidden.push(...twins);
      await check();
      await screen.findByText("Make yours private");
      hidden.length = 0;
    }
    if (step === "different task" || step === "different team") {
      act(() =>
        useTaskMoveDialogStore.getState().openOverview({
          taskId: step === "different task" ? "task-2" : "task-1",
          taskTitle: "Another move",
          environmentId:
            step === "different team" ? "env-other" : INPUTS.environmentId,
          teamName: "Test team",
        }),
      );
      held.add(mine.chatId);
      act(openReview);
    } else {
      await check();
      await screen.findByRole("radio", { name: /Leave with me/ });
      held.add(mine.chatId);
      await check();
    }
    await screen.findAllByText(/identity is already in use/);
    await user.click(screen.getByRole("radio", { name: /Leave with me/ }));
    expect(await startClashMove(user)).toMatchObject({
      leaveChatIds: [mine.chatId],
      privateChatIds: ["c-scratch"],
      cloudCopyChatIds: [],
    });
  });

  it.each(clashCases)(
    "%s clash, %s, answer %s has a way out",
    async (kind, order, answer) => {
      const user = userEvent.setup();
      const { mine } = mountClash(kind, order, answer);
      if ((kind === "root" && answer) || kind === "hidden") {
        if (kind === "hidden") {
          await user.click(
            await screen.findByRole("radio", { name: /Leave with me/ }),
          );
        }
        const takeBack = await screen.findByRole("button", {
          name: "Take it back",
        });
        if (kind === "hidden")
          expect
            .soft(screen.getByRole("dialog").textContent)
            .not.toMatch(/Other bot|two bots/);
        await user.click(takeBack);
      }
      if (kind === "root" || kind === "hidden") {
        await screen.findByText("Make yours private");
        expect(screen.queryByRole("radio")).toBeNull();
        if (kind === "hidden")
          expect(screen.getByRole("dialog").textContent).not.toMatch(
            /Other bot|two bots/,
          );
        await user.click(screen.getByRole("button", { name: "Open bot" }));
        reopenAfterMakingPrivate(mine);
      } else {
        await screen.findAllByText(
          ["worker", "private worker"].includes(kind)
            ? /A worker chat can’t move because its identity is already in use/
            : /identity is already in use/,
        );
        expect(
          screen.getByRole("radio", { name: /Move last synced copy/ }),
        ).toHaveProperty("disabled", true);
        if (kind === "private worker") {
          await user.click(screen.getByRole("button", { name: "Share some" }));
          await user.click(screen.getByRole("checkbox", { name: /My bot/ }));
        } else
          await user.click(
            screen.getByRole("radio", { name: /Leave with me/ }),
          );
      }
      if (kind === "at target leftover tick") {
        const draft = useTaskMoveDialogStore
          .getState()
          .draftsByKey.get(moveDraftKey("task-1", INPUTS.environmentId));
        expect(draft?.privateTicked.has(mine.chatId)).toBe(false);
      }
      expect(await startClashMove(user)).toMatchObject({
        leaveChatIds: [
          "worker",
          "at target",
          "at target leftover tick",
        ].includes(kind)
          ? [mine.chatId]
          : [],
        privateChatIds: [],
        cloudCopyChatIds: [],
      });
    },
  );

  function controlPreviews() {
    const respond = harness.taskMove.getMockImplementation();
    if (!respond) throw new Error("missing move handler");
    const plans: TaskMovePlan[] = [];
    const queue: Promise<TaskMovePreviewRead>[] = [];
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "preview") return respond(call);
      plans.push(call.body.plan);
      return queue.shift() ?? respond(call);
    });
    const hold = () => {
      const reply = Promise.withResolvers<TaskMovePreviewRead>();
      queue.push(reply.promise);
      return reply;
    };
    return { plans, hold };
  }

  it("checks the plan again after Take it back even with an earlier clean preview pending", async () => {
    const user = userEvent.setup();
    const { hidden, other } = mountClash("late twin", "mine-first", null);
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    const { plans, hold } = controlPreviews();
    const clean = hold();
    if (!INPUTS.preview) throw new Error("expected a clean preview");
    const preview = INPUTS.preview;
    await user.click(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    );
    await waitFor(() =>
      expect(plans[0]?.privateChatIds).toEqual(["c-scratch"]),
    );
    hidden.push(other);
    await user.click(screen.getByRole("radio", { name: /Leave with me/ }));
    await user.click(
      await screen.findByRole("button", { name: "Take it back" }),
    );
    await waitFor(() => expect(plans.slice(1)).toContainEqual(plans[0]), {
      timeout: 2000,
    });
    await screen.findByText("Make yours private");
    await act(async () => {
      clean.resolve({ kind: "preview", preview });
      await clean.promise;
    });
    expect(screen.getByText("Make yours private")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toContain("Other bot");
  });

  it("keeps the review visible across rapid choices and rechecks a completed plan", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (!inputs?.preview) throw new Error("expected loaded move inputs");
    const scratch = inputs.chats[3];
    harness.inputs = {
      ...inputs,
      chats: [
        inputs.chats[0],
        scratch,
        { ...scratch, chatId: "draft", title: "Draft notes" },
      ],
    };
    mount();
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    const start = () => screen.getByTestId("task-move-start");
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    const toggle = async (name: RegExp) => {
      await user.click(screen.getByRole("checkbox", { name }));
      expect(screen.getByRole("combobox", { name: "Computer" })).toBeTruthy();
      expect(screen.queryByTestId("task-move-blocker")).toBeNull();
      expect(start()).toHaveProperty("disabled", true);
    };
    const { plans, hold } = controlPreviews();
    const first = hold();
    await toggle(/Flame graph scratch/);
    const second = hold();
    await toggle(/Draft notes/);
    const last = hold();
    await toggle(/Draft notes/);
    expect(plans.map((plan) => plan.privateChatIds)).toEqual([
      ["c-scratch"],
      ["c-scratch", "draft"],
      ["c-scratch"],
    ]);
    last.resolve({ kind: "preview", preview: inputs.preview });
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    await act(async () => {
      first.resolve({ kind: "refused", code: "FEATURE_OFF" });
      second.resolve({ kind: "refused", code: "NOT_OWNER" });
      await Promise.all([first.promise, second.promise]);
    });
    expect(start()).toHaveProperty("disabled", false);
    const back = hold();
    await toggle(/Flame graph scratch/);
    expect(plans.at(-1)?.privateChatIds).toEqual([]);
    back.resolve({ kind: "preview", preview: inputs.preview });
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
  });

  it("lets a selected private bot be unticked after the preview blocks it and its worker", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded inputs");
    const root = inputs.chats[3];
    harness.inputs = {
      ...inputs,
      chats: [
        inputs.chats[0],
        root,
        {
          ...root,
          chatId: "c-worker",
          parentChatId: root.chatId,
          title: "Private worker",
          chatKind: "agent",
        },
      ],
    };
    mount();
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    const start = () => screen.getByTestId("task-move-start");
    const checkbox = () =>
      screen.getByRole("checkbox", { name: /Flame graph scratch/ });
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));

    // The next preview reports a conflict on the root and a size limit on its worker.
    harness.inputs = {
      ...harness.inputs,
      preview: {
        ...inputs.preview,
        blockingChats: [
          { chatId: root.chatId, reason: "owner-clash" },
          {
            chatId: "c-worker",
            reason: "too-large",
            historyBytes: 214_000_000,
          },
        ],
      },
    };
    await user.click(checkbox());
    expect(await screen.findByText(/identity is already in use/)).toBeTruthy();
    expect(
      screen.getByText(/Private worker .*history is too large/),
    ).toBeTruthy();
    expect(start()).toHaveProperty("disabled", true);
    expect(checkbox().getAttribute("aria-checked")).toBe("true");
    expect(checkbox()).toHaveProperty("disabled", false);
    const previewsBeforeRepair = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(checkbox());
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBeforeRepair),
    );
  });

  it("shows the selection disclosure beside the next private bot when the first is blocked", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded inputs");
    harness.inputs = {
      ...inputs,
      chats: [
        ...inputs.chats,
        { ...inputs.chats[3], chatId: "other", title: "Other private bot" },
      ],
      preview: {
        ...inputs.preview,
        blockingChats: [{ chatId: "c-scratch", reason: "owner-clash" }],
      },
    };
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    await screen.findByText(/identity is already in use/);
    const agents = screen.getAllByTestId("task-move-private-agent");
    expect(agents[0].textContent).toMatch(/identity is already in use/i);
    expect(agents[1].textContent).toContain(
      "Everyone in Acme Platform will be able to read selected bots.",
    );
  });

  it("keeps the newer failed setup check after an older focus refresh succeeds", async () => {
    const finishes: Array<(result: boolean) => void> = [];
    harness.refreshDestinationSetup.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finishes.push(resolve);
        }),
    );
    harness.inputs = INPUTS;
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId("task-move-setup-details-btn"));

    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(finishes).toHaveLength(1));
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(finishes).toHaveLength(2));

    finishes[1](false);
    await screen.findByText("We couldn’t check this move");
    await act(async () => {
      finishes[0](true);
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    });
    expect(screen.getByText("We couldn’t check this move")).toBeTruthy();
  });

  it.each([
    ["editable destination", true, false, true],
    ["viewer destination", false, false, false],
    ["transport read-only destination", true, true, false],
  ] as const)(
    "shows Slack Open Connectors only for %s",
    async (_name, canEdit, transportReadOnly, visible) => {
      const currentInputs = harness.inputs;
      if (currentInputs === null || currentInputs.preview === null)
        throw new Error("expected loaded preview");
      harness.inputs = {
        ...currentInputs,
        destinationAccess: { canEdit, transportReadOnly },
        preview: {
          ...currentInputs.preview,
          bindingImpacts: [
            {
              chatId: "c-api",
              provider: "slack",
              scopeLabel: "#eng",
              outcome: "may_pause",
              canConnectToPrevent: true,
            },
          ],
        },
      };
      const user = userEvent.setup();
      mount();
      await user.click(await screen.findByRole("button", { name: "Details" }));
      const connectorButton = screen.queryByRole("button", {
        name: "Open Connectors ↗",
      });
      expect(connectorButton !== null).toBe(visible);
    },
  );

  it("opens the setup details breadcrumb without inline secret or OAuth controls", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Details" }));
    expect(await screen.findByText(/Integrations & secrets/)).toBeTruthy();
    expect(screen.queryByLabelText(/Add secret/i)).toBeNull();
    expect(screen.queryByLabelText(/OAuth/i)).toBeNull();
  });

  it("shows a link that keeps running without pause guidance beside one that will pause", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move preview");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "linear",
            scopeLabel: "OPS Operations",
            outcome: "may_pause",
            keepsRunning: true,
            canConnectToPrevent: false,
          },
          {
            chatId: "c-api",
            provider: "linear",
            scopeLabel: "ENG Engineering",
            outcome: "will_pause",
            canConnectToPrevent: false,
          },
        ],
      },
    };
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Details" }));
    const kept = (await screen.findByText("Linear · OPS Operations")).closest(
      "li",
    );
    expect(kept?.textContent).toContain("Keeps running");
    expect(kept?.textContent).not.toContain(
      "Recreate in Bot Settings after move",
    );
    const paused = screen.getByText("Linear · ENG Engineering").closest("li");
    expect(paused?.textContent).toContain("Will pause");
  });

  it("shows the workspace re-linking guidance and a real Slack controls summary", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move preview");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "slack",
            scopeLabel: "#eng",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
          {
            chatId: "c-api",
            provider: "discord",
            scopeLabel: "#ops",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      },
    };
    harness.recheckingSources = true;
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Details" }));
    expect(document.body.textContent).toContain(
      "Re-links if workspace matches; otherwise pauses",
    );
    expect(
      screen.getByRole("button", { name: "Open Connectors ↗" }),
    ).toBeTruthy();
    expect(
      screen
        .getByTestId("task-move-details-check-again")
        .querySelectorAll("span").length,
    ).toBeGreaterThan(0);
  });

  it("opens team members from the CO_OWNER_OUTSIDE_TEAM remedy", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.targetAdmin = true;
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Open team members" }),
    );
    expect(harness.navigate).toHaveBeenCalledWith("members");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-acme",
    });
  });

  it("opens team computer settings for the destination team", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.targetEditor = true;
    harness.inputs = {
      ...inputs,
      targets: [],
      preview: null,
    };
    mount();
    await userEvent.setup().click(
      await screen.findByRole("button", {
        name: "Connect a computer",
      }),
    );
    expect(harness.navigate).toHaveBeenCalledWith("members", "team-computers");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-acme",
    });
  });

  it("takes a removed computer back to the owning team", async () => {
    const preview = INPUTS.preview;
    if (!preview) throw new Error("expected preview");
    const root = { ...INPUTS.chats[0], ownerUserId: "env-previous" };
    harness.inputs = {
      ...INPUTS,
      sourceEnvironmentId: "env-previous",
      direction: "team-to-team",
      chats: [root],
      preview: {
        ...preview,
        blockingChats: [{ reason: "no-synced-copy", chatId: root.chatId }],
      },
    };
    harness.sourceCanEdit = true;
    harness.removedHostIds.add(root.hostId);
    mount();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Connect a computer" }));
    expect(harness.navigate).toHaveBeenCalledWith("members", "team-computers");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-previous",
    });
  });

  it("does not offer team members to an Editor or Sharing when that view is unreachable", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.targetEditor = true;
    harness.sharingReachable = false;
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        refusals: ["CO_OWNER_OUTSIDE_TEAM", "FEATURE_OFF"],
      },
    };
    mount();
    await screen.findByTestId("task-move-blocker");
    expect(
      screen.queryByRole("button", { name: "Open team members" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Sharing" })).toBeNull();
  });

  it("shows a definite start refusal as a blocked screen with only Close", async () => {
    const user = userEvent.setup();
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "start")
        return Promise.resolve({ kind: "refused", code: "NOT_OWNER" });
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    const blocker = await screen.findByTestId("task-move-blocker");
    expect(blocker.textContent).toContain("Only the owner can move it");
    expect(screen.queryByTestId("task-move-overview")).toBeNull();
    expect(screen.queryByTestId("task-move-choices-left")).toBeNull();
    expect(screen.queryByTestId("task-move-start")).toBeNull();
    expect(
      Array.from(
        screen
          .getByRole("dialog")
          .querySelectorAll('[data-slot="dialog-footer"] button'),
        (button) => button.textContent.trim(),
      ),
    ).toEqual(["Close"]);
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(useTaskMoveSetupStore.getState().records.size).toBe(0);
  });

  it("replaces a stale TASK_MOVING start refusal with a fresh move read", async () => {
    const user = userEvent.setup();
    let starts = 0;
    let reads = 0;
    const laterRead = Promise.withResolvers<unknown>();
    let deferRead = false;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "get") {
        reads += 1;
        if (deferRead) return laterRead.promise;
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      }
      if (call.op === "start" && starts++ === 0)
        return Promise.resolve({ kind: "refused", code: "TASK_MOVING" });
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const view = mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    const beforeReads = reads;
    const beforePreviews = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() => expect(reads).toBeGreaterThan(beforeReads));
    await waitFor(() =>
      expect(screen.queryByTestId("task-move-blocker")).toBeNull(),
    );
    expect(screen.getByTestId("task-move-overview")).toBeTruthy();
    expect(
      harness.taskMove.mock.calls.filter(([call]) => call.op === "preview"),
    ).toHaveLength(beforePreviews);
    deferRead = true;
    const start = screen.getByTestId("task-move-start");
    start.focus();
    const poll = queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.moves(),
      type: "active",
    });
    await waitFor(() => expect(reads).toBeGreaterThan(beforeReads + 1));
    view.rerender(reviewDialog());
    expect(document.activeElement).toBe(start);
    laterRead.resolve({ kind: "move", move: null, startsAllowed: true });
    await poll;
    expect(screen.queryByTestId("task-move-blocker")).toBeNull();
  });

  it("replaces a stale CHAT_NOT_MOVABLE refusal with the private bot found in a fresh preview", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    const preview = inputs.preview;
    let starts = 0;
    const laterPreview = Promise.withResolvers<unknown>();
    let deferPreview = false;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview") {
        if (deferPreview) return laterPreview.promise;
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      }
      if (call.op === "start" && starts++ === 0) {
        harness.inputs = {
          ...inputs,
          preview: {
            ...preview,
            blockingChats: [
              {
                chatId: "c-scratch",
                reason: "too-large",
                historyBytes: 214_000_000,
              },
            ],
          },
        };
        return Promise.resolve({ kind: "refused", code: "CHAT_NOT_MOVABLE" });
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const view = mount();
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    const privateChoice = screen.getByRole("checkbox", {
      name: /Flame graph scratch/,
    });
    await user.click(privateChoice);
    const start = screen.getByTestId("task-move-start");
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    const previewsBefore = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(start);
    expect(await screen.findByText(/history is too large/)).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    ).toHaveProperty("disabled", false);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBefore),
    );
    deferPreview = true;
    const retry = queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.previews(),
      type: "active",
    });
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBefore + 1),
    );
    view.rerender(reviewDialog());
    expect(screen.queryByTestId("task-move-blocker")).toBeNull();
    laterPreview.resolve({ kind: "preview", preview: harness.inputs?.preview });
    await retry;
    expect(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    ).toBeTruthy();
  });

  it("rechecks a blocked reason and keeps the review answers", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        refusals: ["CO_OWNER_OUTSIDE_TEAM", "UNKNOWN"],
      },
    };
    const preservedChoices = {
      ...INITIAL_MOVE_CHOICES,
      privateTicked: new Set(["c-scratch"]),
    };
    useTaskMoveDialogStore
      .getState()
      .setDraftChoices(moveDraftKey("task-1", "env-acme"), preservedChoices);
    mount();
    expect(await screen.findByTestId("task-move-blocker")).toBeTruthy();
    expect(screen.getByTestId("task-move-blocker").textContent).toContain(
      "isn’t in Acme Platform",
    );
    expect(screen.queryByText("The task can’t move right now")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Computer" })).toBeNull();
    const before = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["UNKNOWN"] },
    };
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("The task can’t move right now");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Check again" }),
      ).toHaveProperty("disabled", false),
    );
    harness.inputs = inputs;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByRole("combobox", { name: "Computer" });
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(before),
    );
    expect(harness.refreshDestinationSetup).toHaveBeenCalledTimes(2);
    const preview = harness.taskMove.mock.calls
      .filter(([call]) => call.op === "preview")
      .at(-1)?.[0];
    expect(
      preview?.op === "preview" ? preview.body.plan.privateChatIds : [],
    ).toContain("c-scratch");
  });

  it("keeps an editable size refusal in review until the new preview passes", async () => {
    const preview = INPUTS.preview;
    if (!preview) throw new Error("expected preview");
    const [bot, , , privateBot] = INPUTS.chats;
    harness.inputs = {
      ...INPUTS,
      chats: [
        bot,
        ...Array.from({ length: 999 }, (_, i) => ({
          ...bot,
          chatId: `child-${String(i)}`,
          parentChatId: bot.chatId,
        })),
        privateBot,
      ],
    };
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "preview")
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      const full = call.body.plan.privateChatIds.includes(privateBot.chatId);
      return Promise.resolve({
        kind: "preview",
        preview: { ...preview, refusals: full ? ["TOO_MANY_CHATS"] : [] },
      });
    });
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    const toggle = () =>
      screen.getByRole("checkbox", { name: /Flame graph scratch/ });
    await user.click(toggle());
    await screen.findByText(/A move can take 1,000 chats/);
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(toggle());
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });

  it("waits for critical reads before showing any blocked remedy", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    harness.targetAdmin = true;
    harness.readsLoading = true;
    const view = mount();
    expect(
      screen.queryByRole("button", { name: "Open team members" }),
    ).toBeNull();
    harness.readsLoading = false;
    view.rerender(reviewDialog());
    await screen.findByTestId("task-move-blocker");
    expect(
      screen.getByRole("button", { name: "Open team members" }),
    ).toBeTruthy();
    harness.refreshDestinationSetup.mockResolvedValue(false);
    harness.inputs = inputs;
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("We couldn’t check this move");
    expect(screen.queryByTestId("task-move-start")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open team members" }),
    ).toBeNull();
  });

  it("coalesces overlapping Check again presses while critical reads refresh", async () => {
    let finish: (result: boolean) => void = () => undefined;
    const gate = {
      promise: new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    };
    harness.refreshDestinationSetup.mockReturnValue(gate.promise);
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    const user = userEvent.setup();
    mount();
    const checkAgain = await screen.findByRole("button", {
      name: "Check again",
    });
    await user.click(checkAgain);
    expect(document.activeElement).toBe(checkAgain);
    await waitFor(() =>
      expect(checkAgain.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.click(checkAgain);
    expect(harness.refreshDestinationSetup).toHaveBeenCalledOnce();
    finish(true);
    await waitFor(() =>
      expect(checkAgain.getAttribute("aria-disabled")).toBe("false"),
    );
  });

  it.each([
    ["TARGET_HOST_INVALID", /can’t be used/],
    ["on-target-computer", /already runs on/],
  ] as const)(
    "keeps %s fixable at Computer with a disabled Move",
    async (code, expected) => {
      const inputs = harness.inputs;
      if (inputs === null || inputs.preview === null)
        throw new Error("expected loaded move inputs");
      harness.inputs = {
        ...inputs,
        preview: {
          ...inputs.preview,
          refusals:
            code === "TARGET_HOST_INVALID" ? [code] : ["CHAT_NOT_MOVABLE"],
          blockingChats:
            code === "on-target-computer"
              ? [{ chatId: "c-api", reason: "on-target-computer" }]
              : [],
        },
      };
      mount();
      const computer = await screen.findByRole("combobox", {
        name: "Computer",
      });
      const describedBy = computer.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      const error = document.getElementById(describedBy ?? "");
      expect(error?.textContent).toMatch(expected);
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        true,
      );
    },
  );

  it("locks Close while starting and keeps setup pending after a transport failure", async () => {
    const user = userEvent.setup();
    let failStart: (error: Error) => void = () => undefined;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "start") {
        return new Promise((_resolve, reject) => {
          failStart = reject;
        });
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
        "disabled",
        true,
      ),
    );
    expect(useTaskMoveSetupStore.getState().records.size).toBe(1);
    failStart(new Error("network down"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(useTaskMoveSetupStore.getState().records.size).toBe(1);
  });

  it("shows another active move and opens it without claiming it as this start", async () => {
    const user = userEvent.setup();
    const otherMoveId = "move-from-another-viewer";
    mount();
    await screen.findByRole("combobox", { name: "Computer" });
    act(() => {
      useTaskMoveDialogStore
        .getState()
        .setMoveHidden("task-1", otherMoveId, true);
      queryClient.setQueryData(taskMoveQueryKeys.move("user-me", "task-1"), {
        kind: "move",
        move: baseMove({ moveId: otherMoveId }),
        startsAllowed: false,
      });
    });
    await screen.findByText("It’s already moving");
    await user.click(screen.getByRole("button", { name: "Show the move" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(useTaskMoveDialogStore.getState().started).toBeNull();
    expect(
      useTaskMoveDialogStore
        .getState()
        .hiddenMoveIds.has(taskMoveInstanceKey("task-1", otherMoveId)),
    ).toBe(false);
  });

  it("rechecks a blocker before a successful start hands off to progress once", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (!inputs?.preview) throw new Error("expected a preview");
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    harness.pathname = "/settings";
    let started: TaskMove | null = null;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview,
        });
      if (call.op === "start") started = baseMove({ moveId: call.body.moveId });
      return Promise.resolve({
        kind: "move",
        move: started,
        startsAllowed: !started,
      });
    });
    mount();
    await screen.findByTestId("task-move-blocker");
    harness.inputs = inputs;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(useTaskMoveDialogStore.getState().started).toBeNull();
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      harness.taskMove.mock.calls.filter(([call]) => call.op === "start"),
    ).toHaveLength(1);
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(useTaskMoveDialogStore.getState().started).toMatchObject({
      taskId: "task-1",
      viewerId: "user-me",
      teamName: "Acme Platform",
    });
  });

  it("hands off a polled start once from outside the task and keeps it hidden", async () => {
    const user = userEvent.setup();
    const startAnswer = Promise.withResolvers<unknown>();
    let observedMove: TaskMove | null = null;
    harness.pathname = "/settings";
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "get")
        return Promise.resolve({
          kind: "move",
          move: observedMove,
          startsAllowed: true,
        });
      if (call.op === "start") return startAnswer.promise;
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.some(([call]) => call.op === "start"),
      ).toBe(true),
    );

    const start = harness.taskMove.mock.calls.find(
      ([call]) => call.op === "start",
    )?.[0];
    if (start?.op !== "start") throw new Error("Expected a start");
    const { moveId } = start.body;
    observedMove = baseMove({ moveId });
    await queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(useTaskMoveDialogStore.getState().started).toMatchObject({
      taskId: "task-1",
      moveId,
      viewerId: "user-me",
    });
    act(() =>
      useTaskMoveDialogStore.getState().setMoveHidden("task-1", moveId, true),
    );
    startAnswer.resolve({
      kind: "move",
      move: observedMove,
      startsAllowed: false,
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(
      useTaskMoveDialogStore
        .getState()
        .hiddenMoveIds.has(taskMoveInstanceKey("task-1", moveId)),
    ).toBe(true);
  });

  it("suspends in Settings and resumes on Details with refreshed reads on the same route", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move inputs");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "slack",
            scopeLabel: "#eng",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      },
    };
    const user = userEvent.setup();
    const view = mount();
    await user.click(await screen.findByRole("button", { name: "Details" }));
    await user.click(
      await screen.findByRole("button", { name: "Open Connectors ↗" }),
    );
    expect(
      useTaskMoveDialogStore.getState().suspendedForConnectors,
    ).not.toBeNull();
    expect(harness.navigate).toHaveBeenCalledWith("mcp-servers");
    harness.pathname = "/settings";
    view.rerender(reviewDialog());
    harness.pathname = "/";
    view.rerender(reviewDialog());
    expect(await screen.findByTestId("task-move-setup-details")).toBeTruthy();
    await waitFor(() =>
      expect(harness.refreshDestinationSetup).toHaveBeenCalled(),
    );
  });

  it("purges suspended choices when Settings returns on another route or a new move replaces it", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move inputs");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "slack",
            scopeLabel: "#eng",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      },
    };
    const user = userEvent.setup();
    const view = mount();
    await user.click(await screen.findByRole("button", { name: "Details" }));
    await user.click(
      await screen.findByRole("button", { name: "Open Connectors ↗" }),
    );
    const draftKey = moveDraftKey("task-1", "env-acme");
    expect(useTaskMoveDialogStore.getState().draftsByKey.has(draftKey)).toBe(
      true,
    );
    harness.pathname = "/settings";
    view.rerender(reviewDialog());
    harness.pathname = "/epics/task-2/chat";
    view.rerender(reviewDialog());
    expect(useTaskMoveDialogStore.getState().suspendedForConnectors).toBeNull();
    expect(useTaskMoveDialogStore.getState().draftsByKey.has(draftKey)).toBe(
      false,
    );
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    await user.click(await screen.findByRole("button", { name: "Details" }));
    await user.click(
      await screen.findByRole("button", { name: "Open Connectors ↗" }),
    );
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-2",
      taskTitle: "Other task",
      environmentId: "env-other",
      teamName: "Other",
    });
    expect(useTaskMoveDialogStore.getState().suspendedForConnectors).toBeNull();
    expect(useTaskMoveDialogStore.getState().draftsByKey.has(draftKey)).toBe(
      false,
    );
  });

  it("resumes after a split-pane Settings tab closes on the same route", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move inputs");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "slack",
            scopeLabel: "#eng",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      },
    };
    const user = userEvent.setup();
    const view = mount();
    await user.click(await screen.findByRole("button", { name: "Details" }));
    await user.click(
      await screen.findByRole("button", { name: "Open Connectors ↗" }),
    );
    const tabs = useTabsStore.getState();
    useTabsStore.setState({
      ...tabs,
      activeItemId: "split-settings",
      items: [
        {
          kind: "split",
          id: "split-settings",
          left: { kind: "tab", ref: { kind: "epic", id: "task-1" } },
          right: { kind: "tab", ref: { kind: "settings", id: "settings" } },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
    });
    view.rerender(reviewDialog());
    expect(
      useTaskMoveDialogStore.getState().suspendedForConnectors,
    ).not.toBeNull();
    const splitState = useTabsStore.getState();
    useTabsStore.setState({ ...splitState, items: [], activeItemId: null });
    view.rerender(reviewDialog());
    expect(await screen.findByTestId("task-move-setup-details")).toBeTruthy();
    await waitFor(() =>
      expect(harness.refreshDestinationSetup).toHaveBeenCalled(),
    );
  });
});

describe("the setup details of a move", () => {
  function details(destinationSecrets: DestinationSecretsRead): string {
    const bot = { chatId: "a", title: "Alpha", appearance: null };
    render(
      <Dialog open>
        <DialogContent>
          <TaskMoveSetupDetailsView
            taskId="task-1"
            breadcrumbLabel="Move to Acme"
            destinationLabel="Acme"
            setup={buildPreMoveSetup({
              movingBots: [bot],
              sourceFactsByChatId: new Map([
                ["a", { requestedSecrets: ["STRIPE_KEY"], mcpServers: [] }],
              ]),
              bindingImpacts: [],
              destination: {
                label: "Acme",
                kind: "team",
                canEdit: true,
                transportReadOnly: false,
                targetHost: { label: "MacBook", sandbox: false },
                secretsReachComputers: true,
              },
              destinationSecrets,
              destinationConnectors: {
                services: { status: "ok", services: [] },
                servers: { status: "ok", servers: [] },
              },
            })}
            rechecking={false}
            taskTitle="Checkout latency"
            onBack={vi.fn()}
            onCheckAgain={vi.fn()}
            onOpenConnectors={vi.fn()}
          />
        </DialogContent>
      </Dialog>,
    );
    return screen.getByTestId("task-move-setup-details").textContent;
  }

  it("says that everything is configured only once the destination's secrets are read", () => {
    const configured = "Everything moving bots use is configured in Acme.";
    const reading = details({ status: "loading" });
    expect(reading).toContain("Checking the setup in Acme…");
    expect(reading).not.toContain(configured);
    cleanup();

    const names = new Set(["STRIPE_KEY"]);
    expect(details({ status: "ok", names, computerNames: names })).toContain(
      configured,
    );
  });
});
