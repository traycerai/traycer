/**
 * A new task's Send, through the real composer, its real send actions and the
 * real draft store; the create request is the harness's. A new task belongs
 * wherever the computer picked in the composer belongs, so Send reads the
 * owner from that computer as it stands when it is pressed.
 */
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import {
  COMPOSER_DRAFTS_KEY,
  NEW_CONVERSATION_DRAFTS_KEY,
} from "@traycer-clients/shared/draft-entry-operations";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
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
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  HOST_ID,
  LANDING_SURFACE,
  editComposerContent,
  mountComposer,
  payloadAt,
  prepareComposerContent,
  sharedComposerMocks,
} from "./landing-composer-real-actions-harness";
import * as actionsModule from "@/components/home/hooks/use-landing-composer-actions";
import { sendDraftOnceReady } from "@/hooks/composer/use-send-once-ready";
import { markOpenedDraftAsNewTask } from "@/components/task-bots/intro-drafts";
import { setMobileApp } from "@/lib/mobile-app";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setWebApp } from "@/lib/mobile-app";
import { landingDraftKey } from "@/lib/persist/keys";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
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
  readStoredComposerDraftContent,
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
import {
  installComposerWebLocks,
  removeComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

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

const PERSON = { kind: "user", id: "user-a" } as const;
const ACME = { kind: "team", id: "org-acme", name: "acme" } as const;
const SOMEONE_ELSE = { kind: "user", id: "user-b" } as const;

/** Who owns each computer, as the host directory's rows say. */
const world = vi.hoisted(() => ({
  owners: {} as Partial<Record<string, object>>,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-connection-registry")
      >();
    return {
      ...actual,
      readHostDirectoryEntry: (hostId: string) => {
        const owner = world.owners[hostId];
        // A computer this file names no owner for is read from the rows a
        // test installed.
        if (owner === undefined) return actual.readHostDirectoryEntry(hostId);
        return hostId === "host-test"
          ? { hostId, label: "Test PC", kind: "local", owner }
          : {
              hostId,
              label: hostId,
              kind: "remote",
              owner,
              sandbox: null,
              remoteStatus: null,
              publicKey: `${hostId}-key`,
            };
      },
    };
  },
);

/** A new id each test: a deleted draft's id is retired and is not drawn again. */
let DRAFT_ID = "send-draft-0";
let draftCount = 0;

/**
 * A new task, the composer mounted on it and pinned to `hostId`, and "hello"
 * typed.
 */
async function newTaskOn(hostId: string): Promise<RenderResult> {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  markOpenedDraftAsNewTask(DRAFT_ID);
  useSurfaceHostSelectionStore.getState().setSelection(LANDING_SURFACE, hostId);
  const view = mountComposer(DRAFT_ID, null);
  await prepareComposerContent();
  vi.useFakeTimers();
  return view;
}

/** The person picks another computer for the composer. */
function moveComposerTo(hostId: string): void {
  act(() => {
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(LANDING_SURFACE, hostId);
  });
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
  return payloadAt(createEpic.mock.calls[0]?.[0], ["owner"]) ?? null;
}

function sentText(): string {
  const content = payloadAt(createEpic.mock.calls[0]?.[0], [
    "epic",
    "initialUserPrompt",
  ]);
  return typeof content === "string" ? content : "";
}

/**
 * The admission of a Send the composer is held on, until the test lets it
 * through: a press has reserved its task, but its submission has not attached
 * to it yet, which is when the draft can still change under the press (an
 * owner read still in flight holds a real admission the same way).
 */
const admission = { gate: null as Promise<void> | null };

/** Holds the admission of the next presses open; the returned function lets them through. */
function holdAdmission(): () => void {
  const open = Promise.withResolvers<void>();
  admission.gate = open.promise;
  return () => {
    admission.gate = null;
    open.resolve();
  };
}

function holdAdmissionsOnRequest(): void {
  const useActions = actionsModule.useLandingComposerActions;
  const spy = vi
    .spyOn(actionsModule, "useLandingComposerActions")
    .mockImplementation((target) => {
      const actions = useActions(target);
      return {
        ...actions,
        admitIntroDraft: (...args) => {
          const { gate } = admission;
          return gate === null
            ? actions.admitIntroDraft(...args)
            : gate.then(() => actions.admitIntroDraft(...args));
        },
      };
    });
  onTestFinished(() => {
    spy.mockRestore();
    admission.gate = null;
  });
}

beforeEach(() => {
  lostAnswer.enabled = false;
  lostAnswer.deadlineOutcome = "deadline-given-up";
  lostAnswer.pollVerdict = null;
  lostAnswer.probeVerdict = null;
  lostAnswer.probes = 0;
  useInitialChatHandoffStore.getState().resetForTests();
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
  DRAFT_ID = `send-draft-${String(++draftCount)}`;
  world.owners = {
    "host-test": PERSON,
    "host-mine": PERSON,
    "host-acme": ACME,
    "host-other": SOMEONE_ELSE,
  };
  useAuthStore.setState({
    shareableTeams: [{ teamId: "org-acme", slug: "acme" } as never],
  });
});

afterEach(() => {
  vi.useRealTimers();
  setMobileApp(false);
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
  it("keeps a pending send alive when a second draft opens and remains focused", async () => {
    await newTaskOn("host-test");
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    press();
    await advance(0);
    expect(createEpic).toHaveBeenCalledTimes(1);
    const secondId = `${DRAFT_ID}-second`;
    act(() => {
      useLandingDraftStore.getState().createDraftWithId(secondId, null);
      markOpenedDraftAsNewTask(secondId);
    });
    const first = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === DRAFT_ID);
    expect(first?.closedOnThisDevice).not.toBe(true);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(secondId);
    await advance(0);
    expect(createEpic).toHaveBeenCalledTimes(1);
  });

  it("hands queued words, unfinished input and the captured billing context to the created chat", async () => {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    markOpenedDraftAsNewTask(DRAFT_ID);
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

describe("a message another window asked to send", () => {
  it("is sent by the composer once it can, with its text and the permission asked for", async () => {
    await newTaskOn("host-test");
    expect(createEpic).not.toHaveBeenCalled();

    // The composer's own permission is supervised.
    sendDraftOnceReady(DRAFT_ID, "full_access");
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentText()).toBe("hello");
    expect(
      payloadAt(createEpic.mock.calls[0]?.[0], [
        "chat",
        "initialMessage",
        "settings",
        "permissionMode",
      ]),
    ).toBe("full_access");
  });
});

describe("an unanswered create", () => {
  // A browser answer is saved under the composer lock.
  beforeEach(async () => {
    installComposerWebLocks();
    await useComposerDraftStore.persist.rehydrate();
  });
  afterEach(removeComposerWebLocks);

  it.each(["retry", "edit and resubmit", "intent retry"] as const)(
    "%s reuses the first create's wire fields and billing after the clock and selection change",
    async (recovery) => {
      lostAnswer.enabled = true;
      if (recovery === "intent retry") {
        // A local handshake advertises only unary methods.
        recordNegotiatedHostManifest(HOST_ID, {
          "epic.create": { major: 1, minor: 7 },
        });
        onTestFinished(resetNegotiatedManifests);
      }
      useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
      markOpenedDraftAsNewTask(DRAFT_ID);
      mountComposer(DRAFT_ID, null);
      await prepareComposerContent();
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const firstAnswer = Promise.withResolvers<unknown>();
      createEpic.mockImplementationOnce(() => firstAnswer.promise);
      createEpic.mockImplementation(() => new Promise(() => undefined));

      press();
      await advance(0);
      expect(createEpic).toHaveBeenCalledTimes(1);
      const first = createEpic.mock.calls[0]?.[0];
      expect(
        payloadAt(first, ["chat", "initialMessage", "accountContext"]),
      ).toEqual({ type: "PERSONAL" });
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      firstAnswer.reject(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "connection closed before reply",
          requestId: "lost-create",
          method: "epic.create",
          fatalDetails: null,
        }),
      );
      await advance(0);
      await advance(HELD_LANDING_SEND_DEADLINE_MS + 1);
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      act(() => {
        useAccountContextStore.setState({
          accountContext: { type: "TEAM", teamId: "org-acme" },
        });
      });
      vi.setSystemTime(Date.now() + 10_000);
      if (recovery !== "edit and resubmit") {
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      } else {
        press();
      }
      await advance(0);
      expect(createEpic).toHaveBeenCalledTimes(2);
      if (recovery === "intent retry") {
        const pending = screen.getByRole("button", { name: "Retry" });
        expect(pending.hasAttribute("disabled")).toBe(true);
        expect(
          within(pending).getByTestId("composer-host-notice-action-pending"),
        ).toBeTruthy();
        expect(lostAnswer.probes).toBe(0);
      }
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
    markOpenedDraftAsNewTask(DRAFT_ID);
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
  beforeEach(holdAdmissionsOnRequest);

  /**
   * The lost create, its deadline passed, and Retry pressed with the text
   * unchanged while its admission is held open: the press took the lost
   * create's ids, and the draft can change before its attempt attaches.
   */
  async function retryAfterLostAnswer(
    verdict: "absent" | "exists",
  ): Promise<{ readonly lost: ReservedTask; readonly letThrough: () => void }> {
    lostAnswer.enabled = true;
    lostAnswer.probeVerdict = verdict;
    await newTaskOn("host-test");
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
    await advance(0);
    expect(createEpic).toHaveBeenCalledTimes(1);
    await advance(HELD_LANDING_SEND_DEADLINE_MS + 1);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    const letThrough = holdAdmission();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    // The unchanged press took the lost create's ids again.
    expect(reservedTask().reservation.epicId).toBe(lost.reservation.epicId);
    return { lost, letThrough };
  }

  it("goes out under new ids with the attempt's content when the lost create is absent, taking the queue and the unfinished text with it", async () => {
    const { lost, letThrough } = await retryAfterLostAnswer("absent");
    typeInTask(["queued words"], "unfinished words");
    useComposerDraftStore
      .getState()
      .replaceDraft(lost.address, textDoc("other window"), null);
    editComposerContent(textDoc("hello with edits"));
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    letThrough();
    await advance(0);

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
    const { lost, letThrough } = await retryAfterLostAnswer("exists");
    editComposerContent(textDoc("hello with edits"));
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    letThrough();
    await advance(0);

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
    markOpenedDraftAsNewTask(DRAFT_ID);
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

describe("a Retry after a refusal, when the draft was edited while the Send's admission was open", () => {
  beforeEach(holdAdmissionsOnRequest);

  /** Pressed, edited while its admission was open, refused; the box holds the edited text. */
  async function refusedAfterEditDuringAdmission(): Promise<unknown> {
    await newTaskOn("host-test");
    createEpic.mockResolvedValue({ refusal: { message: "not now" } });
    const letThrough = holdAdmission();
    press();
    await advance(500);
    editComposerContent(textDoc("hello with edits"));
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    letThrough();
    await advance(0);
    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentText()).toBe("hello with edits");
    return createEpic.mock.calls[0]?.[0];
  }

  it("reuses the ids the refused create was issued under, though the press carried other text", async () => {
    const first = await refusedAfterEditDuringAdmission();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advance(0);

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
    const first = await refusedAfterEditDuringAdmission();

    editComposerContent(textDoc("another message"));
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    press();
    await advance(0);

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
    markOpenedDraftAsNewTask(DRAFT_ID);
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
    markOpenedDraftAsNewTask(DRAFT_ID);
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

  it("keeps the draft when another browser tab added text while the create was out", async () => {
    // Only the website shares its drafts between tabs.
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    const { answer } = await closeWhileCreateIsOut();
    // The other tab's write, as this one finds it in the shared storage.
    const owner = useAuthStore.getState().contextMetadata?.userId ?? null;
    const key = landingDraftRowKey(landingDraftKey(owner), DRAFT_ID, true);
    const row = localStorage.getItem(key);
    if (row === null) throw new Error("the draft has no saved row");
    localStorage.setItem(key, row.replace('"hello"', '"hello and more"'));
    expect(localStorage.getItem(key)).not.toBe(row);

    await act(async () => {
      answer.resolve({ roomInfo: null });
      await answer.promise;
    });
    await advance(0);

    expect(
      useLandingDraftStore.getState().drafts.map((draft) => draft.id),
    ).toContain(DRAFT_ID);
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
  markOpenedDraftAsNewTask(DRAFT_ID);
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

const followUpWarning = "Couldn't save your follow-up.";
const ordinaryWarning = "Your draft hasn't been saved.";
const warningId = "phone-draft-save-failed";

function interceptJournal(task: ReservedTask) {
  const owner = task.reservation.userId;
  if (owner === null) throw new Error("Expected a signed-in owner");
  const composer = phoneDraftRowKey(
    COMPOSER_DRAFTS_KEY,
    owner,
    "pending",
    "active",
  );
  const modal = phoneDraftRowKey(
    NEW_CONVERSATION_DRAFTS_KEY,
    owner,
    "pending",
    "active",
  );
  const denied = { composer: true, modal: false, onlyFollowUp: false };
  const rejected: string[] = [];
  const local = localStorage.setItem.bind(localStorage);
  const session = sessionStorage.setItem.bind(sessionStorage);
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (
        this === localStorage &&
        ((key === composer &&
          denied.composer &&
          (!denied.onlyFollowUp || value.includes("follow-up"))) ||
          (key === modal && denied.modal))
      ) {
        rejected.push(key);
        throw new DOMException("quota exceeded", "QuotaExceededError");
      }
      (this === localStorage ? local : session)(key, value);
    });
  onTestFinished(() => {
    storage.mockRestore();
  });
  return { denied, rejected, composer, modal, storage };
}

function observeWarnings() {
  const error = vi.spyOn(toast, "error").mockReturnValue("toast");
  const dismiss = vi.spyOn(toast, "dismiss");
  onTestFinished(() => {
    error.mockRestore();
    dismiss.mockRestore();
  });
  function retry() {
    const action: unknown = error.mock.calls.at(-1)?.[1]?.action;
    if (
      !isRecord(action) ||
      action.label !== "Retry" ||
      typeof action.onClick !== "function"
    )
      throw new Error("Expected a draft Retry action");
    Reflect.apply(action.onClick, action, [
      new MouseEvent("click", { cancelable: true }),
    ]);
  }
  return { error, dismiss, retry };
}

const retryClick: unknown = expect.any(Function);
const retryOptions = {
  id: warningId,
  duration: Infinity,
  cancel: null,
  action: { label: "Retry", onClick: retryClick },
};
const followUpOptions = {
  ...retryOptions,
  description:
    "It is still in the message box. Send it before you close this window.",
};
const ordinaryOptions = {
  ...retryOptions,
  description: "Keep this tab open and try saving again.",
};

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
  const { storage, rejected, composer } = interceptJournal(task);
  const { error, retry } = observeWarnings();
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
  expect(rejected).toContain(composer);
  expect(error).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledWith("Couldn't save your follow-up.", {
    ...retryOptions,
    description:
      "It is still in the message box. Send it before you close this window.",
  });
  expect(error.mock.calls.map(([message]) => message)).not.toContain(
    "Couldn't create task.",
  );
  expect(pendingTaskText(epicId)).toBeNull();
  storage.mockRestore();
  retry();
  expect(readStoredComposerDraftContent(task.address)).toEqual(kept.content);
  expect(replace).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledTimes(1);
});

it("keeps a foreign draft and the follow-up under a fresh identity on inline quota refusal", async () => {
  const { answer, task } = await sendFromDraftInStrip();
  const key = chatDraftKey(task.address);
  useComposerDraftStore
    .getState()
    .replaceDraft(task.address, textDoc("replica"), null);
  const row = readComposerDraftSnapshot(task.address);
  expect(row.draftId).toEqual(expect.any(String));
  useComposerDraftStore.setState((state) => ({
    drafts: {
      ...state.drafts,
      [key]: { ...row, origin: "replica", ownerHostId: "foreign-host" },
    },
  }));
  holdPendingTaskText(task.reservation.epicId, textDoc("follow-up"));
  holdPendingTaskSelection(task.reservation.epicId, { from: 1, to: 3 });
  const { storage, rejected, composer } = interceptJournal(task);
  const { error, retry } = observeWarnings();
  await answerCreate(answer);
  const kept = readComposerDraftSnapshot(task.address);
  expect(kept.draftId).toEqual(expect.any(String));
  expect(kept.draftId).not.toBe(row.draftId);
  expect(kept).toMatchObject({
    supersedes: row.draftId,
    ownerHostId: null,
    origin: null,
    selection: { from: 10, to: 12 },
  });
  expect(kept.content.content).toEqual([
    ...(textDoc("replica").content ?? []),
    ...(textDoc("follow-up").content ?? []),
  ]);
  expect(rejected).toContain(composer);
  expect(error).toHaveBeenCalledExactlyOnceWith(
    followUpWarning,
    followUpOptions,
  );
  storage.mockRestore();
  retry();
  expect(readStoredComposerDraftContent(task.address)).toEqual(kept.content);
});

it("keeps one follow-up warning and Retry when Web Locks refuses the answer", async () => {
  const locks = installFakeWebLocks();
  onTestFinished(locks.restore);
  const { answer, task } = await sendFromDraftInStrip();
  await withAccountStorageLock(() => undefined);
  holdPendingTaskText(task.reservation.epicId, textDoc("follow-up"));
  const { error, retry, dismiss } = observeWarnings();
  const allow = locks.refuseRequests();
  await answerCreate(answer);
  expect(readComposerDraftSnapshot(task.address).content).toEqual(
    textDoc("follow-up"),
  );
  expect(readStoredComposerDraftContent(task.address)).toBeNull();
  expect(error).toHaveBeenCalledExactlyOnceWith(
    followUpWarning,
    followUpOptions,
  );
  allow();
  retry();
  await withAccountStorageLock(() => undefined);
  expect(readStoredComposerDraftContent(task.address)).toEqual(
    textDoc("follow-up"),
  );
  expect(dismiss).toHaveBeenCalledWith(warningId);
  expect(error).toHaveBeenCalledTimes(1);
});

it("keeps the older ordinary failure until Retry reaches the follow-up", async () => {
  const { answer, task } = await sendFromDraftInStrip();
  const other = { ...task.address, chatId: "unrelated" };
  const { denied, storage } = interceptJournal(task);
  const { error, retry, dismiss } = observeWarnings();
  expect(() =>
    useComposerDraftStore
      .getState()
      .setSnapshot(other, textDoc("elsewhere"), null),
  ).toThrow("quota exceeded");
  expect(error).toHaveBeenCalledExactlyOnceWith(
    ordinaryWarning,
    ordinaryOptions,
  );
  holdPendingTaskText(task.reservation.epicId, textDoc("follow-up"));
  await answerCreate(answer);
  expect(error).toHaveBeenCalledTimes(1);
  expect(readComposerDraftSnapshot(task.address).content).toEqual(
    textDoc("follow-up"),
  );
  denied.onlyFollowUp = true;
  retry();
  expect(readStoredComposerDraftContent(other)).toEqual(textDoc("elsewhere"));
  expect(readStoredComposerDraftContent(task.address)).toBeNull();
  expect(error).toHaveBeenNthCalledWith(2, followUpWarning, followUpOptions);
  expect(dismiss).not.toHaveBeenCalledWith(warningId);
  storage.mockRestore();
  retry();
  expect(readStoredComposerDraftContent(task.address)).toEqual(
    textDoc("follow-up"),
  );
  expect(dismiss).toHaveBeenCalledWith(warningId);
  expect(error).toHaveBeenCalledTimes(2);
});

it.each(["modal", "follow-up"])(
  "retains the outstanding warning after selective recovery when %s fails first",
  async (first) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const { answer, task } = await sendFromDraftInStrip();
    await withAccountStorageLock(() => undefined);
    holdPendingTaskText(task.reservation.epicId, textDoc("follow-up"));
    const { error, retry, dismiss } = observeWarnings();
    const { denied, rejected, composer, modal } = interceptJournal(task);
    denied.modal = true;
    const writeModal = async () => {
      useNewConversationModalStore
        .getState()
        .setContent("modal-" + DRAFT_ID, textDoc("modal edit"));
      await withAccountStorageLock(() => undefined);
    };
    const putModalFirst = first === "modal";
    if (putModalFirst) await writeModal();
    await answerCreate(answer);
    await withAccountStorageLock(() => undefined);
    if (!putModalFirst) await writeModal();
    expect(rejected).toContain(composer);
    expect(rejected).toContain(modal);
    expect(error.mock.calls).toEqual(
      putModalFirst
        ? [
            [ordinaryWarning, ordinaryOptions],
            [followUpWarning, followUpOptions],
          ]
        : [[followUpWarning, followUpOptions]],
    );
    denied.composer = !putModalFirst;
    denied.modal = putModalFirst;
    retry();
    await withAccountStorageLock(() => undefined);
    expect(error.mock.calls.at(-1)).toEqual(
      putModalFirst
        ? [ordinaryWarning, ordinaryOptions]
        : [followUpWarning, followUpOptions],
    );
    expect(error).toHaveBeenCalledTimes(putModalFirst ? 3 : 1);
    expect(readStoredComposerDraftContent(task.address)).toEqual(
      putModalFirst ? textDoc("follow-up") : null,
    );
    expect(dismiss).not.toHaveBeenCalledWith(warningId);
    denied.modal = false;
    denied.composer = false;
    retry();
    await withAccountStorageLock(() => undefined);
    expect(readStoredComposerDraftContent(task.address)).toEqual(
      textDoc("follow-up"),
    );
    expect(dismiss).toHaveBeenCalledWith(warningId);
    expect(error).toHaveBeenCalledTimes(putModalFirst ? 3 : 1);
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
  markOpenedDraftAsNewTask(DRAFT_ID);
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

it("shows the host's refusal, retries, and keeps the draft editable with its text after another refusal", async () => {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  markOpenedDraftAsNewTask(DRAFT_ID);
  mountComposer(DRAFT_ID, null);
  await prepareComposerContent();
  vi.useFakeTimers();
  const message = "This computer can’t open its local store.";
  createEpic.mockResolvedValue({
    refusal: { kind: "local-store-unavailable", message, remedy: "Repair it." },
  });

  press();
  await advance(0);
  expect(screen.getByRole("alert").textContent).toContain(message);
  expect(screen.queryByText(/confirm delivery/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await advance(0);
  expect(createEpic).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("alert").textContent).toContain(message);
  expect(taskReservationsSnapshot().has(DRAFT_ID)).toBe(false);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Submit landing" })
      .disabled,
  ).toBe(false);
  expect(draftText()).toBe("hello");
});

it.each([
  {
    computer: "a sandbox",
    hostId: "host-sandbox",
    sentence:
      "This sandbox's disk is full. Free up some space, then send again in a minute.",
  },
  {
    computer: "any other computer",
    hostId: "host-mine",
    sentence:
      "The host computer is out of disk space. Free some space on it, then try again.",
  },
])(
  "names the full disk in the unsent notice on $computer, and Retry sends again",
  async ({ hostId, sentence }) => {
    installHostDirectoryRows([sandboxHostEntry("host-sandbox", ACME)]);
    onTestFinished(resetHostDirectoryRows);
    createEpic.mockRejectedValue(
      new HostRpcError({
        code: "E_HOST_STORAGE_FULL",
        message: "ENOSPC: no space left on device",
        requestId: "full-disk-create",
        method: "epic.create",
        fatalDetails: null,
      }),
    );
    await newTaskOn(hostId);

    press();
    await advance(0);
    expect(within(screen.getByRole("alert")).getByText(sentence)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advance(0);
    expect(createEpic).toHaveBeenCalledTimes(2);
  },
);

it("reserves the task's tab at the press and releases it with the draft back when the create is refused", async () => {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  markOpenedDraftAsNewTask(DRAFT_ID);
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
  await newTaskOn("host-test");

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

describe("a new task is sent as whoever owns the computer picked for it", () => {
  it("sends as the team once the composer moves from the person's own computer to a team's", async () => {
    await newTaskOn("host-mine");

    moveComposerTo("host-acme");
    press();
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentOwner()).toEqual({ kind: "team", teamId: "org-acme" });
    expect(host.createDispatchHostIds).toEqual(["host-acme"]);
  });

  it("sends Personal once the composer moves from a team's computer to the person's own", async () => {
    await newTaskOn("host-acme");

    moveComposerTo("host-mine");
    press();
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentOwner()).toBeNull();
    expect(host.createDispatchHostIds).toEqual(["host-mine"]);
  });

  it("on the installed phone, sends a new task on a team's computer as the team's", async () => {
    setMobileApp(true);
    await newTaskOn("host-acme");

    press();
    await advance(0);

    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentOwner()).toEqual({ kind: "team", teamId: "org-acme" });
  });

  it("sends nothing on someone else's computer, keeps the text, and says to pick one of the person's own", async () => {
    await newTaskOn("host-other");

    press();
    await advance(0);

    expect(createEpic).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        "This computer isn't yours. Pick one of your own computers.",
      ),
    ).toBeTruthy();
    act(() => {
      draftRuntimeRegistry.flush(DRAFT_ID);
    });
    expect(draftText()).toBe("hello");
  });

  describe("with a sandbox staged", () => {
    function stageSandbox(
      configuration:
        | { readonly kind: "personal" }
        | {
            readonly kind: "team";
            readonly teamId: string;
            readonly teamName: string;
          },
    ): void {
      act(() => {
        useStagedSandboxStore
          .getState()
          .stage(LANDING_SURFACE, { ...STAGED_NEW_TARGET, configuration });
      });
    }

    beforeEach(() => {
      // The harness signs user-a in; a staged send is handed to its task only
      // while this window's account stores are that account's too, as they are
      // once a person is signed in.
      const previousTarget = boundAccountPreferences();
      bindAccountPreferences({
        accountId: "user-a",
        legacyEmail: "user-a@example.com",
      });
      onTestFinished(() => bindAccountPreferences(previousTarget));
    });

    it("sends a staged team sandbox's task as that team's, on that team's computer", async () => {
      await newTaskOn("host-acme");
      vi.useRealTimers();
      stageSandbox({ kind: "team", teamId: "org-acme", teamName: "acme" });
      vi.useFakeTimers();

      press();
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

    it("sends nothing on a team's computer with a personal sandbox staged, and says to pick one of the person's own computers", async () => {
      await newTaskOn("host-acme");
      vi.useRealTimers();
      stageSandbox({ kind: "personal" });
      vi.useFakeTimers();

      press();
      await advance(0);

      expect(createEpic).not.toHaveBeenCalled();
      expect(
        screen.getByText(
          "To use this sandbox, pick one of your own computers.",
        ),
      ).toBeTruthy();
    });
  });
});
