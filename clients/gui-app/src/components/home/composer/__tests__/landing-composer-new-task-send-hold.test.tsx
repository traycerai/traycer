/**
 * A new task opened before the environment directory answered is marked with
 * an environment that is provisional. Its Send waits for the directory, a few
 * seconds at most, so the task is created under the environment the directory
 * gives it. The composer, its real send actions and the real draft store are
 * under test; the create request is the harness's.
 */
import { toast } from "sonner";
import { z } from "zod";
import {
  act,
  fireEvent,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { EpicExistenceVerdict } from "@/lib/epics/epic-existence-poll";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  LANDING_SURFACE,
  editComposerContent,
  mountComposer,
  payloadAt,
  prepareComposerContent,
  sharedComposerMocks,
} from "./landing-composer-real-actions-harness";
import {
  NEW_TASK_SEND_HOLD_MS,
  __resetNewTaskActionsForTesting,
  markNewDraftAsNewTask,
  registerNewTaskTarget,
} from "@/components/task-bots/new-conversation-actions";
import type {
  IntroDraftEnvironment,
  IntroDraftSpec,
} from "@/components/task-bots/intro-drafts";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useTabsStore } from "@/stores/tabs/store";
import { tabItemId } from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";
import {
  selectInitialChatHandoff,
  selectNewTaskHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  holdPendingTaskSelection,
  holdPendingTaskText,
  pendingTaskText,
  taskReservationsSnapshot,
  type TaskReservation,
} from "@/stores/home/pending-task";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { persistKey, STORE_KEYS } from "@/lib/persist";

const lostAnswer = vi.hoisted(() => ({
  enabled: false,
  /** What the deadline's lookup finds, while `enabled`. */
  deadlineOutcome: "deadline-given-up" as
    | "deadline-given-up"
    | "deadline-absent",
  /** What the error path's poll finds, when set. */
  pollVerdict: null as EpicExistenceVerdict | null,
  probeVerdict: null as EpicExistenceVerdict | null,
  probes: 0,
}));
vi.mock("@/lib/epics/epic-existence-poll", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/epics/epic-existence-poll")>();
  return {
    ...actual,
    probeEpicExistence: (
      ...args: Parameters<typeof actual.probeEpicExistence>
    ) => {
      if (lostAnswer.probeVerdict === null)
        return actual.probeEpicExistence(...args);
      lostAnswer.probes += 1;
      return Promise.resolve(lostAnswer.probeVerdict);
    },
    pollEpicExistence: (
      input: Parameters<typeof actual.pollEpicExistence>[0],
    ) => {
      if (lostAnswer.pollVerdict !== null)
        return Promise.resolve(lostAnswer.pollVerdict);
      if (lostAnswer.enabled) return Promise.resolve("unknown" as const);
      return actual.pollEpicExistence(input);
    },
  };
});
vi.mock("@/lib/epics/held-landing-sends", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/epics/held-landing-sends")>();
  return {
    ...actual,
    decideAtDeadline: (...args: Parameters<typeof actual.decideAtDeadline>) =>
      lostAnswer.enabled
        ? Promise.resolve(lostAnswer.deadlineOutcome)
        : actual.decideAtDeadline(...args),
  };
});

const { createEpic, host } = sharedComposerMocks();

/** Who owns the computer the task is created on, as its directory row says. */
const world = vi.hoisted(() => ({
  owner: { kind: "user", id: "user-a" } as object,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readHostDirectoryEntry: (hostId: string) =>
      hostId === "host-test"
        ? { hostId, label: "Test PC", kind: "local", owner: world.owner }
        : null,
  }),
);

const PERSONAL: IntroDraftEnvironment = {
  id: "personal",
  bucket: "personal",
  ownerId: null,
  hostId: null,
};

const TEAM: IntroDraftEnvironment = {
  id: "env-acme",
  bucket: "team",
  ownerId: "org-acme",
  hostId: null,
};

/** A new id each test: a deleted draft's id is retired and is not drawn again. */
let DRAFT_ID = "hold-draft-0";
let draftCount = 0;
const TEAM_OWNER = { kind: "team", id: "org-acme", name: "acme" };
const USER_OWNER = { kind: "user", id: "user-a" };

function taskSpec(environment: IntroDraftEnvironment): IntroDraftSpec {
  return { environment };
}

const unregisters: Array<() => void> = [];

/** Publishes where a new task starts, as the app shell does, answered or not. */
function publish(environment: IntroDraftEnvironment, answered: boolean): void {
  unregisters.push(
    registerNewTaskTarget({
      spec: taskSpec(environment),
      environments: [],
      navigate: vi.fn(),
      answered,
    }),
  );
}

function draftIntro() {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === DRAFT_ID)?.intro;
}

/**
 * A new task opened under Personal while the directory had not answered
 * (provisional), the composer mounted on it, and "hello" typed.
 */
async function provisionalNewTask(): Promise<RenderResult> {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  publish(PERSONAL, false);
  markNewDraftAsNewTask(DRAFT_ID);
  expect(draftIntro()?.provisional).toBe(true);
  const view = mountComposer(DRAFT_ID, null);
  await prepareComposerContent();
  vi.useFakeTimers();
  return view;
}

function press(): void {
  fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
}

/** Lets the timers and the promises they settle run for `ms`. */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function textDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

interface ReservedTask {
  readonly reservation: TaskReservation;
  readonly scope: InitialChatHandoffScope;
  readonly address: { readonly epicId: string; readonly chatId: string };
}

/** The task the press reserved for the draft, with the scope of its record. */
function reservedTask(): ReservedTask {
  const reservation = taskReservationsSnapshot().get(DRAFT_ID);
  if (reservation === undefined) throw new Error("expected a reservation");
  return {
    reservation,
    scope: {
      hostId: reservation.hostId,
      userId: reservation.userId,
      epicId: reservation.epicId,
    },
    address: { epicId: reservation.epicId, chatId: reservation.chatId },
  };
}

/**
 * What the person did in the task's chat while its create was unanswered:
 * queued words in the task's record, and the unfinished text this window's
 * box holds until the answer.
 */
function typeInTask(queued: readonly string[], unfinished: string): void {
  const { reservation, scope } = reservedTask();
  act(() => {
    useInitialChatHandoffStore.getState().attachFollowUps(
      scope,
      reservation.chatId,
      reservation.messageId,
      queued.map((text, index) => ({
        text,
        messageId: `follow-up-${String(index)}`,
        clientActionId: `follow-up-action-${String(index)}`,
      })),
    );
    holdPendingTaskText(reservation.epicId, textDoc(unfinished));
  });
}

function draftText(): string {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === DRAFT_ID);
  if (draft === undefined) throw new Error("expected the draft");
  return extractPlainTextFromComposerJSONContent(draft.content);
}

function sentOwner(): unknown {
  return payloadAt(createEpic.mock.calls[0]?.[0], ["owner"]);
}

function sentText(): string {
  const content = payloadAt(createEpic.mock.calls[0]?.[0], [
    "epic",
    "initialUserPrompt",
  ]);
  return typeof content === "string" ? content : "";
}

beforeEach(() => {
  __resetNewTaskActionsForTesting();
  lostAnswer.enabled = false;
  lostAnswer.deadlineOutcome = "deadline-given-up";
  lostAnswer.pollVerdict = null;
  lostAnswer.probeVerdict = null;
  lostAnswer.probes = 0;
  useInitialChatHandoffStore.getState().resetForTests();
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
  DRAFT_ID = `hold-draft-${String(++draftCount)}`;
  world.owner = USER_OWNER;
  useAuthStore.setState({
    shareableTeams: [{ teamId: "org-acme", slug: "acme" } as never],
  });
});

afterEach(() => {
  vi.useRealTimers();
  for (const unregister of unregisters.splice(0)) unregister();
  __resetNewTaskActionsForTesting();
  lostAnswer.enabled = false;
  lostAnswer.deadlineOutcome = "deadline-given-up";
  lostAnswer.pollVerdict = null;
  lostAnswer.probeVerdict = null;
  lostAnswer.probes = 0;
  useInitialChatHandoffStore.getState().resetForTests();
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
});

describe("a pending new task across draft and chat transitions", () => {
  it("keeps a held send alive when a second draft opens and remains focused", async () => {
    world.owner = TEAM_OWNER;
    await provisionalNewTask();
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    press();
    await advance(500);
    const secondId = `${DRAFT_ID}-second`;
    act(() => {
      useLandingDraftStore.getState().createDraftWithId(secondId, null);
      markNewDraftAsNewTask(secondId);
    });
    const first = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === DRAFT_ID);
    expect(first?.closedOnThisDevice).not.toBe(true);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(secondId);
    act(() => {
      publish(TEAM, true);
    });
    await advance(0);
    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentOwner()).toEqual({ kind: "team", teamId: "org-acme" });
    expect(useLandingDraftStore.getState().activeDraftId).toBe(secondId);
  });

  it("hands queued words, unfinished input and the captured billing context to the created chat", async () => {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, true);
    markNewDraftAsNewTask(DRAFT_ID);
    mountComposer(DRAFT_ID, null);
    await prepareComposerContent();
    vi.useFakeTimers();
    const answer = Promise.withResolvers<unknown>();
    createEpic.mockImplementation(() => answer.promise);
    press();
    await advance(0);
    expect(createEpic).toHaveBeenCalledTimes(1);
    typeInTask(["first follow-up", "second follow-up"], "unfinished thought");
    act(() => {
      useAccountContextStore.setState({
        accountContext: { type: "TEAM", teamId: "org-acme" },
      });
    });
    await act(async () => {
      answer.resolve({ roomInfo: null });
      await answer.promise;
    });
    await advance(0);
    const handoff = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    ).at(0);
    if (handoff === undefined || handoff.chatId === null)
      throw new Error("expected the first chat handoff");
    expect(handoff.accountContext).toEqual({ type: "PERSONAL" });
    expect(handoff.followUps?.map((entry) => entry.text)).toEqual([
      "first follow-up",
      "second follow-up",
    ]);
    const draft = readComposerDraftSnapshot({
      epicId: handoff.epicId,
      chatId: handoff.chatId,
    });
    expect(extractPlainTextFromComposerJSONContent(draft.content)).toBe(
      "unfinished thought",
    );
  });
});

describe("an unanswered create", () => {
  it.each(["retry", "edit and resubmit"] as const)(
    "%s reuses the first create's wire fields and billing after the clock and selection change",
    async (recovery) => {
      lostAnswer.enabled = true;
      useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
      publish(PERSONAL, true);
      markNewDraftAsNewTask(DRAFT_ID);
      mountComposer(DRAFT_ID, null);
      await prepareComposerContent();
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      createEpic.mockRejectedValueOnce(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "connection closed before reply",
          requestId: "lost-create",
          method: "epic.create",
          fatalDetails: null,
        }),
      );
      createEpic.mockImplementation(() => new Promise(() => undefined));

      press();
      await advance(0);
      expect(createEpic).toHaveBeenCalledTimes(1);
      const first = createEpic.mock.calls[0]?.[0];
      expect(
        payloadAt(first, ["chat", "initialMessage", "accountContext"]),
      ).toEqual({ type: "PERSONAL" });
      await advance(HELD_LANDING_SEND_DEADLINE_MS + 1);
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      act(() => {
        useAccountContextStore.setState({
          accountContext: { type: "TEAM", teamId: "org-acme" },
        });
      });
      vi.setSystemTime(Date.now() + 10_000);
      if (recovery === "retry") {
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      } else {
        press();
      }
      await advance(0);
      expect(createEpic).toHaveBeenCalledTimes(2);
      const second = createEpic.mock.calls[1]?.[0];
      expect(payloadAt(second, ["epic"])).toEqual(payloadAt(first, ["epic"]));
      expect(payloadAt(second, ["chat"])).toEqual(payloadAt(first, ["chat"]));
      expect(
        payloadAt(second, ["chat", "initialMessage", "accountContext"]),
      ).toEqual({ type: "PERSONAL" });
    },
  );
});

it.each(["exists", "absent", "unknown"] as const)(
  "reconciles a changed prompt when the previous create probe returns %s",
  async (verdict) => {
    lostAnswer.enabled = true;
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, true);
    markNewDraftAsNewTask(DRAFT_ID);
    mountComposer(DRAFT_ID, null);
    await prepareComposerContent();
    vi.useFakeTimers();
    createEpic.mockRejectedValueOnce(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "connection closed before reply",
        requestId: "lost-create",
        method: "epic.create",
        fatalDetails: null,
      }),
    );
    createEpic.mockImplementation(() => new Promise(() => undefined));
    press();
    await advance(0);
    expect(createEpic).toHaveBeenCalledTimes(1);
    const first = createEpic.mock.calls[0]?.[0];
    const originalEpic = structuredClone(payloadAt(first, ["epic"]));
    await advance(HELD_LANDING_SEND_DEADLINE_MS + 1);
    editComposerContent(textDoc("hello with edits"));
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    lostAnswer.probeVerdict = verdict;
    press();
    await advance(0);
    expect(lostAnswer.probes).toBe(1);
    if (verdict === "absent") {
      expect(createEpic).toHaveBeenCalledTimes(2);
      const second = createEpic.mock.calls[1]?.[0];
      const newId = payloadAt(second, ["epic", "id"]);
      expect(newId).toBeTypeOf("string");
      expect(newId).not.toBe(payloadAt(first, ["epic", "id"]));
      expect(payloadAt(second, ["epic", "initialUserPrompt"])).toBe(
        "hello with edits",
      );
      expect(payloadAt(first, ["epic"])).toEqual(originalEpic);
      return;
    }
    expect(createEpic).toHaveBeenCalledTimes(1);
    if (verdict === "unknown") {
      expect(screen.getByRole("alert").textContent).toContain(
        "Couldn’t check the previous task. Reconnect to its computer and retry.",
      );
    }
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === DRAFT_ID);
    if (draft === undefined)
      throw new Error("expected the edited draft to remain");
    expect(extractPlainTextFromComposerJSONContent(draft.content)).toBe(
      "hello with edits",
    );
  },
);

describe("a Retry of a create whose answer was lost, pressed unchanged, then the draft changes before the attempt attaches", () => {
  /**
   * The lost create, its deadline passed, and Retry pressed with the text
   * unchanged on a draft whose environment is still provisional: the press is
   * held, so the draft can change before its attempt attaches.
   */
  async function retryAfterLostAnswer(
    verdict: "absent" | "exists",
  ): Promise<{ readonly lost: ReservedTask }> {
    lostAnswer.enabled = true;
    lostAnswer.probeVerdict = verdict;
    await provisionalNewTask();
    createEpic.mockRejectedValueOnce(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "connection closed before reply",
        requestId: "lost-create",
        method: "epic.create",
        fatalDetails: null,
      }),
    );
    createEpic.mockImplementation(() => new Promise(() => undefined));
    press();
    const lost = reservedTask();
    await advance(NEW_TASK_SEND_HOLD_MS);
    expect(createEpic).toHaveBeenCalledTimes(1);
    await advance(HELD_LANDING_SEND_DEADLINE_MS + 1);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    // The unchanged press took the lost create's ids again.
    expect(reservedTask().reservation.epicId).toBe(lost.reservation.epicId);
    return { lost };
  }

  it("goes out under new ids with the attempt's content when the lost create is absent, taking the queue and the unfinished text with it", async () => {
    const { lost } = await retryAfterLostAnswer("absent");
    typeInTask(["queued words"], "unfinished words");
    useComposerDraftStore
      .getState()
      .replaceDraft(lost.address, textDoc("other window"), null);
    editComposerContent(textDoc("hello with edits"));
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).toHaveBeenCalledTimes(2);
    const second = createEpic.mock.calls[1]?.[0];
    expect(payloadAt(second, ["epic", "initialUserPrompt"])).toBe(
      "hello with edits",
    );
    const moved = reservedTask();
    expect(payloadAt(second, ["epic", "id"])).toBe(moved.reservation.epicId);
    expect(moved.reservation.epicId).not.toBe(lost.reservation.epicId);
    expect(moved.reservation.tabId).not.toBe(lost.reservation.tabId);
    const store = useEpicCanvasStore.getState();
    expect(store.tabsById[moved.reservation.tabId]).toBeDefined();
    expect(store.tabsById[lost.reservation.tabId]).toBeUndefined();
    const handoffs = useInitialChatHandoffStore.getState();
    expect(selectInitialChatHandoff(handoffs, lost.scope)).toBeNull();
    expect(
      selectInitialChatHandoff(handoffs, moved.scope)?.followUps?.map(
        (entry) => entry.text,
      ),
    ).toEqual(["queued words"]);
    // The held text moved with the task; the stored row, another window's,
    // stayed under the old ids and none was written under the new ones.
    expect(pendingTaskText(moved.reservation.epicId)).toEqual(
      textDoc("unfinished words"),
    );
    expect(pendingTaskText(lost.reservation.epicId)).toBeNull();
    expect(readComposerDraftSnapshot(lost.address).content).toEqual(
      textDoc("other window"),
    );
    expect(
      extractPlainTextFromComposerJSONContent(
        readComposerDraftSnapshot(moved.address).content,
      ),
    ).toBe("");
  });

  it("sends nothing and keeps the edited draft unsent when the lost create exists", async () => {
    const { lost } = await retryAfterLostAnswer("exists");
    editComposerContent(textDoc("hello with edits"));
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(draftText()).toBe("hello with edits");
    expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);
    expect(
      useEpicCanvasStore.getState().tabsById[lost.reservation.tabId],
    ).toBeUndefined();
  });
});

describe("the record of a failed Send whose lookup was answered", () => {
  function lostCreate(): void {
    createEpic.mockRejectedValueOnce(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "connection closed before reply",
        requestId: "lost-create",
        method: "epic.create",
        fatalDetails: null,
      }),
    );
    createEpic.mockImplementation(() => new Promise(() => undefined));
  }

  async function pressWithLostCreate(): Promise<ReservedTask> {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, true);
    markNewDraftAsNewTask(DRAFT_ID);
    mountComposer(DRAFT_ID, null);
    await prepareComposerContent();
    vi.useFakeTimers();
    lostCreate();
    press();
    const task = reservedTask();
    await advance(0);
    return task;
  }

  function recordOf(task: ReservedTask) {
    return selectInitialChatHandoff(
      useInitialChatHandoffStore.getState(),
      task.scope,
    );
  }

  it.each([
    { verdict: "absent", kept: false },
    { verdict: "unknown", kept: true },
  ] as const)(
    "after a rejected create, a poll that found $verdict keeps the record: $kept",
    async ({ verdict, kept }) => {
      lostAnswer.pollVerdict = verdict;
      const task = await pressWithLostCreate();
      await advance(0);

      expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);
      expect(recordOf(task) !== null).toBe(kept);
    },
  );
});

describe("a Retry after a refusal, when the draft was edited while the Send was held", () => {
  /** Pressed, edited during the hold, refused; the box holds the edited text. */
  async function refusedAfterEditDuringHold(): Promise<unknown> {
    await provisionalNewTask();
    createEpic.mockResolvedValue({ refusal: { message: "not now" } });
    press();
    await advance(500);
    editComposerContent(textDoc("hello with edits"));
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    await advance(NEW_TASK_SEND_HOLD_MS);
    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentText()).toBe("hello with edits");
    return createEpic.mock.calls[0]?.[0];
  }

  it("reuses the ids the refused create was issued under, though the press carried other text", async () => {
    const first = await refusedAfterEditDuringHold();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).toHaveBeenCalledTimes(2);
    const second = createEpic.mock.calls[1]?.[0];
    expect(payloadAt(second, ["epic", "id"])).toBe(
      payloadAt(first, ["epic", "id"]),
    );
    expect(payloadAt(second, ["chat", "initialMessage", "messageId"])).toBe(
      payloadAt(first, ["chat", "initialMessage", "messageId"]),
    );
  });

  it("gets fresh ids when the Retry carries changed text", async () => {
    const first = await refusedAfterEditDuringHold();

    editComposerContent(textDoc("another message"));
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    press();
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).toHaveBeenCalledTimes(2);
    const second = createEpic.mock.calls[1]?.[0];
    expect(payloadAt(second, ["epic", "id"])).not.toBe(
      payloadAt(first, ["epic", "id"]),
    );
  });
});

describe("the ids of a Send that made no task", () => {
  it("are reused by an unchanged Retry after a definite refusal, whose record is withdrawn meanwhile", async () => {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, true);
    markNewDraftAsNewTask(DRAFT_ID);
    mountComposer(DRAFT_ID, null);
    await prepareComposerContent();
    vi.useFakeTimers();
    createEpic.mockResolvedValue({ refusal: { message: "not now" } });

    press();
    const { scope } = reservedTask();
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), scope),
    ).not.toBeNull();
    await advance(0);
    const first = createEpic.mock.calls[0]?.[0];
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), scope),
    ).toBeNull();
    expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(2);
    const second = createEpic.mock.calls[1]?.[0];
    expect(payloadAt(second, ["epic", "id"])).toBe(
      payloadAt(first, ["epic", "id"]),
    );
    expect(payloadAt(second, ["chat", "chatId"])).toBe(
      payloadAt(first, ["chat", "chatId"]),
    );
    expect(payloadAt(second, ["chat", "initialMessage", "messageId"])).toBe(
      payloadAt(first, ["chat", "initialMessage", "messageId"]),
    );
    expect(
      payloadAt(second, ["chat", "initialMessage", "clientActionId"]),
    ).toBe(payloadAt(first, ["chat", "initialMessage", "clientActionId"]));
  });
});

describe("a draft closed while its create is out", () => {
  /** Send pressed with the create unanswered, then the draft's tab closed. */
  async function closeWhileCreateIsOut() {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, true);
    markNewDraftAsNewTask(DRAFT_ID);
    const view = mountComposer(DRAFT_ID, null);
    await prepareComposerContent();
    vi.useFakeTimers();
    const answer = Promise.withResolvers<unknown>();
    createEpic.mockImplementation(() => answer.promise);
    press();
    await advance(0);
    const task = reservedTask();
    typeInTask(["queued words"], "unfinished words");
    expect(
      useInitialChatHandoffStore
        .getState()
        .newTaskOpenings.has(task.reservation.epicId),
    ).toBe(true);

    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
      useLandingDraftStore.getState().closeDraft(DRAFT_ID);
    });
    view.unmount();
    return { task, answer };
  }

  it("no longer holds the reservation, the reserved record or the task's opening mark, and reopening shows the draft", async () => {
    const { task } = await closeWhileCreateIsOut();

    expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);
    expect(
      useEpicCanvasStore.getState().tabsById[task.reservation.tabId],
    ).toBeUndefined();
    expect(
      useInitialChatHandoffStore
        .getState()
        .newTaskOpenings.has(task.reservation.epicId),
    ).toBe(false);

    act(() => {
      useLandingDraftStore.getState().openDraft(DRAFT_ID);
    });
    mountComposer(DRAFT_ID, null);
    expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);
    expect(draftText()).toBe("hello");
  });

  it("still places the task when the create is answered, under a fresh tab", async () => {
    const { task, answer } = await closeWhileCreateIsOut();

    await act(async () => {
      answer.resolve({ roomInfo: null });
      await answer.promise;
    });
    await advance(0);

    const canvas = useEpicCanvasStore.getState();
    expect(canvas.tabsById[task.reservation.tabId]).toBeUndefined();
    const placed = canvas.openTabOrder
      .map((tabId) => canvas.tabsById[tabId])
      .find((tab) => tab?.epicId === task.reservation.epicId);
    expect(placed).toBeDefined();
    expect(placed?.tabId).not.toBe(task.reservation.tabId);
  });

  it("returns what was typed in the task to the draft when the create later fails", async () => {
    const { answer } = await closeWhileCreateIsOut();

    await act(async () => {
      answer.resolve({ refusal: { message: "not now" } });
      await answer.promise;
    });
    await advance(0);

    expect(draftText()).toBe("hello\nqueued words\nunfinished words");
  });

  it("shows the draft with what was typed in the task when it is reopened after the create was refused, with one Retry that sends the create once more", async () => {
    const { task, answer } = await closeWhileCreateIsOut();

    await act(async () => {
      answer.resolve({ refusal: { message: "not now" } });
      await answer.promise;
    });
    await advance(0);
    act(() => {
      useLandingDraftStore.getState().openDraft(DRAFT_ID);
    });
    mountComposer(DRAFT_ID, null);
    const restored = useLandingDraftStore
      .getState()
      .drafts.find((row) => row.id === DRAFT_ID);
    if (restored === undefined || host.installEditor === null)
      throw new Error("expected a restored editor");
    host.content = restored.content;
    host.installEditor();
    await advance(0);

    expect(draftText()).toBe("hello\nqueued words\nunfinished words");
    expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);
    expect(
      useEpicCanvasStore.getState().tabsById[task.reservation.tabId],
    ).toBeUndefined();
    expect(pendingTaskText(task.reservation.epicId)).toBeNull();
    expect(createEpic).toHaveBeenCalledTimes(1);

    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(2);
  });
});

/** A Send pressed with its draft in the strip and the create unanswered. */
async function sendFromDraftInStrip() {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  // The draft's slot in the strip, which the placement replaces.
  const draftRef: TabRef = { kind: "draft", id: DRAFT_ID };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
    activeItemId: tabItemId(draftRef),
    systemTabs: { history: null, settings: null },
    stripOrder: [draftRef],
  });
  publish(PERSONAL, true);
  markNewDraftAsNewTask(DRAFT_ID);
  mountComposer(DRAFT_ID, null);
  await prepareComposerContent();
  vi.useFakeTimers();
  const answer = Promise.withResolvers<unknown>();
  createEpic.mockImplementation(() => answer.promise);
  press();
  await advance(0);
  return { answer, task: reservedTask() };
}

async function answerCreate(answer: PromiseWithResolvers<unknown>) {
  await act(async () => {
    answer.resolve({ roomInfo: null });
    await answer.promise;
  });
  await advance(0);
}

function draftIsInStrip(): boolean {
  return useTabsStore
    .getState()
    .stripOrder.some((ref) => ref.kind === "draft" && ref.id === DRAFT_ID);
}

const storedDrafts = z.object({
  drafts: z.array(z.object({ id: z.string() })),
});

/** The ids of the drafts a reload would restore, as the persist storage holds them. */
async function restorableDraftIds(): Promise<string[]> {
  const { storage, name } = useLandingDraftStore.persist.getOptions();
  if (storage === undefined || name === undefined) {
    throw new Error("The landing draft store has no persist storage");
  }
  const stored = await storage.getItem(name);
  if (stored === null) return [];
  return storedDrafts.parse(stored.state).drafts.map((draft) => draft.id);
}

it("places the task and consumes the draft as the answer is handled, leaving no draft for a reload to send again", async () => {
  const { answer, task } = await sendFromDraftInStrip();
  // Persisted while the create is out, so the check below can see it go.
  await advance(0);
  expect(await restorableDraftIds()).toContain(DRAFT_ID);

  await answerCreate(answer);

  expect(taskReservationsSnapshot().get(DRAFT_ID)?.state).toBe("adopted");
  expect(draftIsInStrip()).toBe(false);
  expect(useEpicCanvasStore.getState().openTabOrder).toContain(
    task.reservation.tabId,
  );
  expect(
    useLandingDraftStore.getState().drafts.map((draft) => draft.id),
  ).not.toContain(DRAFT_ID);
  expect(await restorableDraftIds()).not.toContain(DRAFT_ID);
});

it("places the task and tells the person the follow-up is still in the box when it cannot be saved at the answer, keeping the stored draft above it, its caret, and releasing the reserved record", async () => {
  const { answer, task } = await sendFromDraftInStrip();
  const { epicId, tabId } = task.reservation;
  // Where the caret is in the follow-up's own text.
  const caret = { from: 2, to: 4 };
  // Another window stored a draft for the chat before this one's answer.
  useComposerDraftStore
    .getState()
    .replaceDraft(task.address, textDoc("other window"), null);
  holdPendingTaskText(epicId, textDoc("follow-up"));
  holdPendingTaskSelection(epicId, caret);
  // The composer drafts' storage is full; everything else writes.
  const draftsKey = useComposerDraftStore.persist.getOptions().name;
  const write = Storage.prototype.setItem.bind(window.localStorage);
  const storage = vi.spyOn(Storage.prototype, "setItem");
  onTestFinished(() => {
    storage.mockRestore();
  });
  storage.mockImplementation((key: string, value: string) => {
    if (key === draftsKey)
      throw new DOMException("quota exceeded", "QuotaExceededError");
    write(key, value);
  });
  const error = vi.spyOn(toast, "error").mockReturnValue("toast");
  onTestFinished(() => {
    error.mockRestore();
  });
  const state = useComposerDraftStore.getState();
  const replace = vi.spyOn(state, "replaceDraft");
  onTestFinished(() => {
    replace.mockRestore();
  });
  const canvas = useEpicCanvasStore.getState();
  const release = vi.spyOn(canvas, "releaseReservedEpicTab");
  onTestFinished(() => {
    release.mockRestore();
  });

  await answerCreate(answer);

  expect(taskReservationsSnapshot().get(DRAFT_ID)?.state).toBe("adopted");
  expect(useEpicCanvasStore.getState().openTabOrder).toContain(tabId);
  expect(draftIsInStrip()).toBe(false);
  // One write for the chat's draft at the answer, though the storage refused it.
  expect(replace).toHaveBeenCalledTimes(1);
  expect(replace.mock.calls[0]?.[0]).toEqual(task.address);
  // The reserved record is released whether or not the follow-up was stored.
  expect(release).toHaveBeenCalledTimes(1);
  expect(release.mock.calls[0]?.[0].tabId).toBe(tabId);
  const kept = readComposerDraftSnapshot(task.address);
  expect(kept.content.content).toEqual([
    ...(textDoc("other window").content ?? []),
    ...(textDoc("follow-up").content ?? []),
  ]);
  // Both positions sit after "other window" (12 characters) and the two block
  // boundaries around it.
  expect(kept.selection).toEqual({ from: caret.from + 14, to: caret.to + 14 });
  expect(error).toHaveBeenCalledWith("Couldn't save your follow-up.", {
    description:
      "It is still in the message box. Send it before you close this window.",
  });
  expect(error.mock.calls.map(([message]) => message)).not.toContain(
    "Couldn't create task.",
  );
  expect(pendingTaskText(epicId)).toBeNull();
});

it.each([
  { initialTurnStarted: false, status: "waitingProjection" },
  { initialTurnStarted: true, status: "sending" },
])(
  "places the accepted task and keeps the follow-up when storage refuses the $status transition",
  async ({ initialTurnStarted, status }) => {
    const { answer, task } = await sendFromDraftInStrip();
    typeInTask(["queued words"], "unfinished words");
    const handoffKey = persistKey(STORE_KEYS.initialChatHandoff);
    const write = Storage.prototype.setItem.bind(window.localStorage);
    let refused = 0;
    const storage = vi.spyOn(Storage.prototype, "setItem");
    onTestFinished(() => {
      storage.mockRestore();
    });
    storage.mockImplementation((key: string, value: string) => {
      if (key === handoffKey && value.includes(`"status":"${status}"`)) {
        refused += 1;
        throw new DOMException("quota exceeded", "QuotaExceededError");
      }
      write(key, value);
    });

    await act(async () => {
      answer.resolve({ initialTurnStarted });
      await answer.promise;
    });
    await advance(0);

    expect(refused).toBe(1);
    expect(taskReservationsSnapshot().get(DRAFT_ID)?.state).toBe("adopted");
    expect(useEpicCanvasStore.getState().openTabOrder).toContain(
      task.reservation.tabId,
    );
    expect(draftIsInStrip()).toBe(false);
    expect(
      selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        task.scope,
      )?.followUps?.map((followUp) => followUp.text),
    ).toEqual(["queued words"]);
  },
);

it("keeps the task's reservation and opening mark when the answered create places it and closes the draft", async () => {
  const { answer, task } = await sendFromDraftInStrip();
  const { reservation, scope } = task;
  const clientActionId = selectNewTaskHandoff(
    useInitialChatHandoffStore.getState(),
    reservation.epicId,
    reservation.userId,
  )?.clientActionId;
  expect(clientActionId).toBeDefined();

  await answerCreate(answer);

  const adopted = taskReservationsSnapshot().get(DRAFT_ID);
  expect(adopted?.state).toBe("adopted");
  expect(adopted?.epicId).toBe(reservation.epicId);
  expect(adopted?.tabId).toBe(reservation.tabId);
  expect(adopted?.chatId).toBe(reservation.chatId);
  expect(
    selectNewTaskHandoff(
      useInitialChatHandoffStore.getState(),
      scope.epicId,
      scope.userId,
    )?.clientActionId,
  ).toBe(clientActionId);
});

it("keeps queued and unfinished follow-ups as editable draft paragraphs after close and reopen", async () => {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  publish(PERSONAL, true);
  markNewDraftAsNewTask(DRAFT_ID);
  const view = mountComposer(DRAFT_ID, null);
  await prepareComposerContent();
  vi.useFakeTimers();
  const answer = Promise.withResolvers<unknown>();
  createEpic.mockImplementation(() => answer.promise);
  press();
  await advance(0);
  typeInTask(["queued words"], "unfinished words");
  await act(async () => {
    answer.resolve({ refusal: { message: "not now" } });
    await answer.promise;
  });
  await advance(0);
  act(() => {
    draftRuntimeRegistry.flush(DRAFT_ID);
    useLandingDraftStore.getState().closeDraft(DRAFT_ID);
  });
  view.unmount();
  act(() => {
    useLandingDraftStore.getState().openDraft(DRAFT_ID);
  });
  mountComposer(DRAFT_ID, null);
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === DRAFT_ID);
  if (draft === undefined) throw new Error("expected reopened draft");
  expect(draft.content).toEqual({
    type: "doc",
    content: ["hello", "queued words", "unfinished words"].map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  });
  expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);
  expect(createEpic).toHaveBeenCalledTimes(1);
});

it("retries a refused create, and the draft stays editable with its text after another refusal", async () => {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  publish(PERSONAL, true);
  markNewDraftAsNewTask(DRAFT_ID);
  mountComposer(DRAFT_ID, null);
  await prepareComposerContent();
  vi.useFakeTimers();
  createEpic.mockResolvedValue({ refusal: { message: "not now" } });

  press();
  await advance(0);
  expect(screen.getByRole("alert").textContent).toContain(
    "Couldn’t confirm delivery",
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await advance(0);
  expect(createEpic).toHaveBeenCalledTimes(2);
  expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Submit landing" })
      .disabled,
  ).toBe(false);
  expect(draftText()).toBe("hello");
});

it("reserves the task's tab at the press and releases it with the draft back when the create is refused", async () => {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  publish(PERSONAL, true);
  markNewDraftAsNewTask(DRAFT_ID);
  mountComposer(DRAFT_ID, null);
  await prepareComposerContent();
  vi.useFakeTimers();
  const answer = Promise.withResolvers<unknown>();
  createEpic.mockImplementation(() => answer.promise);

  press();
  await advance(0);
  const { reservation } = reservedTask();
  const canvas = useEpicCanvasStore.getState();
  expect(canvas.tabsById[reservation.tabId]?.epicId).toBe(reservation.epicId);
  expect(canvas.openTabOrder).not.toContain(reservation.tabId);
  expect(payloadAt(createEpic.mock.calls[0]?.[0], ["epic", "id"])).toBe(
    reservation.epicId,
  );

  await act(async () => {
    answer.resolve({ refusal: { message: "not now" } });
    await answer.promise;
  });
  await advance(0);
  expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);
  expect(useEpicCanvasStore.getState().tabsById[reservation.tabId]).toBe(
    undefined,
  );
  expect(useEpicCanvasStore.getState().canvasByTabId[reservation.tabId]).toBe(
    undefined,
  );
});

describe("the Send of a new task whose environment is provisional", () => {
  it("goes out under the answered environment when the directory answers during the hold, the marker confirmed first", async () => {
    world.owner = TEAM_OWNER;
    await provisionalNewTask();
    let markerAtCreate: unknown = "not created";
    createEpic.mockImplementation(() => {
      markerAtCreate = draftIntro();
      return new Promise(() => undefined);
    });

    press();
    await advance(1_000);

    expect(createEpic).not.toHaveBeenCalled();
    // The hold shows the person nothing: the text stays and Send stays live.
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Submit landing" })
        .disabled,
    ).toBe(false);

    act(() => {
      publish(TEAM, true);
    });
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentOwner()).toEqual({ kind: "team", teamId: "org-acme" });
    expect(markerAtCreate).toMatchObject({ kind: "task", environment: TEAM });
    expect(markerAtCreate).not.toHaveProperty("provisional");
  });

  it("goes out under Personal after the bound when the directory never answers, and not a moment before", async () => {
    await provisionalNewTask();

    press();
    await advance(NEW_TASK_SEND_HOLD_MS - 1);

    expect(createEpic).not.toHaveBeenCalled();

    await advance(1);

    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentOwner() ?? null).toBeNull();
    expect(draftIntro()?.environment).toEqual(PERSONAL);
  });

  it("makes one create from Send pressed twice during the hold", async () => {
    await provisionalNewTask();

    press();
    await advance(500);
    press();
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).toHaveBeenCalledTimes(1);
  });

  it("makes one create when the second press comes after the directory answered, before the send went out", async () => {
    world.owner = TEAM_OWNER;
    await provisionalNewTask();

    press();
    act(() => {
      publish(TEAM, true);
    });
    press();
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).toHaveBeenCalledTimes(1);
  });

  it("goes out under the answered environment even when the composer has not drawn it yet", async () => {
    world.owner = TEAM_OWNER;
    await provisionalNewTask();
    press();
    await advance(500);

    // The directory answers outside any React flush: the held send runs on the
    // answer's own microtask, before the composer's next render, so the owner
    // it sends under is the draft's now, not the one the last render saw.
    publish(TEAM, true);
    for (let tick = 0; tick < 40; tick++) await Promise.resolve();

    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentOwner()).toEqual({ kind: "team", teamId: "org-acme" });
  });

  it("sends once from two presses during the hold, even when the create settles at once", async () => {
    await provisionalNewTask();
    createEpic.mockImplementation(() =>
      Promise.resolve({ refusal: { message: "not now" } }),
    );

    press();
    await advance(500);
    press();
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).toHaveBeenCalledTimes(1);
  });

  it("holds the next press again when the held send was refused and the directory is still silent", async () => {
    await provisionalNewTask();
    createEpic.mockImplementation(() =>
      Promise.resolve({ refusal: { message: "not now" } }),
    );
    press();
    await advance(NEW_TASK_SEND_HOLD_MS);
    expect(createEpic).toHaveBeenCalledTimes(1);

    press();
    await advance(NEW_TASK_SEND_HOLD_MS - 1);
    expect(createEpic).toHaveBeenCalledTimes(1);
    await advance(1);

    expect(createEpic).toHaveBeenCalledTimes(2);
  });

  it("sends nothing when the draft is closed during the hold", async () => {
    await provisionalNewTask();

    press();
    await advance(500);
    act(() => {
      useLandingDraftStore.getState().closeDraft(DRAFT_ID);
    });
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).not.toHaveBeenCalled();
  });

  it("sends nothing when the draft is deleted during the hold", async () => {
    await provisionalNewTask();

    press();
    await advance(500);
    act(() => {
      useLandingDraftStore.getState().deleteDraft(DRAFT_ID);
    });
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).not.toHaveBeenCalled();
  });

  it("sends what the box holds when the hold ends, the words typed during it included", async () => {
    await provisionalNewTask();
    const longer: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello world" }] },
      ],
    };

    press();
    await advance(500);
    editComposerContent(longer);
    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentText()).toBe("hello world");
  });

  it("keeps the text in the box while held, and clears nothing before the send goes out", async () => {
    await provisionalNewTask();

    press();
    await advance(1_000);

    expect(createEpic).not.toHaveBeenCalled();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Submit landing" })
        .disabled,
    ).toBe(false);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === DRAFT_ID)?.content,
    ).toMatchObject({ type: "doc" });
  });
});

describe("the Send of a draft that is not held", () => {
  it("goes out at once from a new task whose environment is not provisional", async () => {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, true);
    markNewDraftAsNewTask(DRAFT_ID);
    expect(draftIntro()?.provisional).toBeUndefined();
    mountComposer(DRAFT_ID, null);
    await prepareComposerContent();
    vi.useFakeTimers();

    press();
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(1);
  });

  it("goes out at once from a new task whose directory has answered since it was opened", async () => {
    await provisionalNewTask();
    act(() => {
      publish(PERSONAL, true);
    });
    expect(draftIntro()?.provisional).toBeUndefined();

    press();
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(1);
  });

  it("goes out at once from a draft no control marked as a new task", async () => {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, false);
    mountComposer(DRAFT_ID, null);
    await prepareComposerContent();
    vi.useFakeTimers();

    press();
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(1);
  });

  it("makes one create when Send is pressed again while that create is still unanswered", async () => {
    let release = (): void => undefined;
    const pending = new Promise<{
      readonly refusal: { readonly message: string };
    }>((resolve) => {
      release = () => {
        resolve({ refusal: { message: "held" } });
      };
    });
    createEpic.mockImplementation(() => pending);
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, false);
    mountComposer(DRAFT_ID, null);
    await prepareComposerContent();
    vi.useFakeTimers();

    try {
      press();
      await advance(0);
      expect(createEpic).toHaveBeenCalledTimes(1);
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Submit landing",
        }).disabled,
      ).toBe(true);

      press();
      await advance(0);
      expect(createEpic).toHaveBeenCalledTimes(1);

      await act(async () => {
        release();
        await pending;
      });
      expect(createEpic).toHaveBeenCalledTimes(1);
    } finally {
      release();
    }
  });
});

describe("a held Send whose composer is gone, and one on a staged sandbox", () => {
  it("sends nothing when the composer unmounts during the hold, keeps the text, and sends once from the next composer", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      world.owner = TEAM_OWNER;
      const view = await provisionalNewTask();
      press();
      await advance(500);
      view.unmount();
      await advance(NEW_TASK_SEND_HOLD_MS);
      for (let tick = 0; tick < 40; tick++) await Promise.resolve();

      expect(createEpic).not.toHaveBeenCalled();
      expect(unhandled).toEqual([]);
      const stored = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === DRAFT_ID);
      if (stored === undefined) throw new Error("expected the draft kept");
      expect(extractPlainTextFromComposerJSONContent(stored.content)).toBe(
        "hello",
      );

      // The directory answers, and the person comes back to the draft.
      vi.useRealTimers();
      act(() => {
        publish(TEAM, true);
      });
      mountComposer(DRAFT_ID, null);
      await prepareComposerContent();
      vi.useFakeTimers();
      press();
      await advance(0);

      expect(createEpic).toHaveBeenCalledTimes(1);
      expect(sentOwner()).toEqual({ kind: "team", teamId: "org-acme" });
      expect(sentText()).toBe("hello");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("sends a staged team sandbox's task under the answered environment's team, the owner read when the hold ends", async () => {
    // The harness signs user-a in; a staged send is handed to its task only
    // while this window's account stores are that account's too, as they are
    // once a person is signed in.
    const previousTarget = boundAccountPreferences();
    bindAccountPreferences({
      accountId: "user-a",
      legacyEmail: "user-a@example.com",
    });
    onTestFinished(() => bindAccountPreferences(previousTarget));
    world.owner = TEAM_OWNER;
    await provisionalNewTask();
    vi.useRealTimers();
    act(() => {
      useStagedSandboxStore.getState().stage(LANDING_SURFACE, {
        ...STAGED_NEW_TARGET,
        configuration: {
          kind: "team",
          teamId: "org-acme",
          teamName: "acme",
        },
      });
    });
    vi.useFakeTimers();

    press();
    await advance(1_000);
    expect(createEpic).not.toHaveBeenCalled();

    act(() => {
      publish(TEAM, true);
    });
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(1);
    const request = createEpic.mock.calls[0]?.[0];
    expect(payloadAt(request, ["owner"])).toEqual({
      kind: "team",
      teamId: "org-acme",
    });
    // The staged path: a task with no chat of its own yet.
    expect(payloadAt(request, ["chat"])).toBeNull();
  });
});

describe("the Start a factory idea on a draft whose send is held", () => {
  const EMPTY: JsonContent = { type: "doc", content: [{ type: "paragraph" }] };

  function ideas(): HTMLElement {
    return screen.getByTestId("new-task-ideas");
  }

  it("is not offered once the held send's box is emptied, takes no press, is offered again when the hold ends, and nothing it said reaches the create", async () => {
    host.renderHeader = true;
    await provisionalNewTask();
    createEpic.mockImplementation(() =>
      Promise.resolve({ refusal: { message: "not now" } }),
    );
    press();
    await advance(500);

    editComposerContent(EMPTY);

    expect(ideas().getAttribute("data-offered")).toBe("false");
    expect(ideas().firstElementChild?.hasAttribute("inert")).toBe(true);
    // jsdom does not stop a click on an inert button as a browser does, so this
    // press reaches the handler: its own re-check must refuse it.
    fireEvent.click(within(ideas()).getByText("Start a factory"));
    expect(host.dictated).toEqual([]);

    await advance(NEW_TASK_SEND_HOLD_MS);

    expect(JSON.stringify(createEpic.mock.calls)).not.toContain(
      "/factory-onboarding",
    );
    expect(host.dictated).toEqual([]);
    expect(ideas().getAttribute("data-offered")).toBe("true");
  });
});
