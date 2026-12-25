/**
 * A Start page's first message from its stage to its task or back, against the
 * real opening, stage, draft, runtime and handoff stores.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { forkLandingDraftInPlace } from "@/lib/drafts/landing-draft-fork";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import { openDesktopPreferences } from "@/lib/persist/preference-storage";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  loseStartPageAnswer,
  sendStartPage,
  stageTakesStartPage,
  startPageCreateGoesOut,
  type SentCreate,
} from "@/lib/sandboxes/__tests__/start-page-send.fixture";
import {
  deliverStartPageOpening,
  endStartPageOpeningBeforeCopy,
  followStartPageOpenings,
  forkWithStartPageOpening,
} from "@/lib/sandboxes/start-page-opening";
import { readWindowUnsyncedEdits } from "@/lib/windows/window-unsynced-edits";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxFailure,
  type StagedSandboxPhase,
} from "@/stores/composer/staged-sandbox-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  clearOpeningSends,
  holdStartPageText,
  noteStartPageStopped,
  readStartPageOpening,
  type StartPagePhase,
  type StartPageTask,
} from "@/stores/sandboxes/opening-send-store";

const USER_ID = "user-1";
const DRAFT_ID = "start-draft";
const SURFACE = "start-surface";
const TASK: StartPageTask = {
  epicId: "epic-1",
  chatId: "chat-1",
  hostId: "sandbox-host",
  userId: USER_ID,
};
const SCOPE: InitialChatHandoffScope = {
  hostId: TASK.hostId,
  userId: USER_ID,
  epicId: TASK.epicId,
};
const NOT_SENT = "Your message wasn't sent. It's back in the composer.";

function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function doc(...texts: ReadonlyArray<string>): JsonContent {
  return { type: "doc", content: texts.map(paragraph) };
}

const MESSAGE = doc("fix the login bug");
const TYPED = doc("and then the tests");
const BOTH = doc("fix the login bug", "and then the tests");

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: "" },
    contextMetadata: { userId, username: userId },
  });
}

function savedDraft(): JsonContent | undefined {
  return useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === DRAFT_ID)?.content;
}

function chatDraft() {
  return readComposerDraftSnapshot({
    epicId: TASK.epicId,
    chatId: TASK.chatId,
  });
}

function phase(): StartPagePhase | undefined {
  return readStartPageOpening(DRAFT_ID)?.phase;
}

function ended(line: string | null): StartPagePhase {
  return { kind: "ended", line };
}

function stageTakes(stagePhase: StagedSandboxPhase): void {
  stageTakesStartPage(DRAFT_ID, SURFACE, stagePhase);
}

function send(): void {
  sendStartPage(DRAFT_ID, MESSAGE);
}

/** Send was pressed, its stage took the message, and more was typed. */
function waiting(): void {
  stageTakes("creating");
  send();
  holdStartPageText(DRAFT_ID, {
    typed: TYPED,
    selection: { from: 3, to: 3 },
  });
}

/** The draft's create goes out, and the stage is done with it. */
function createGoesOut(): SentCreate {
  return startPageCreateGoesOut(DRAFT_ID, SURFACE, TASK);
}

function taskTurnsOutToExist(): void {
  useInitialChatHandoffStore.setState((state) => {
    const row = selectInitialChatHandoff(state, SCOPE);
    if (row === null || row.opening === undefined)
      throw new Error("expected the unanswered create's row");
    return {
      handoffs: {
        ...state.handoffs,
        [row.key]: {
          ...row,
          opening: { ...row.opening, committed: true },
        },
      },
    };
  });
}

function taskTurnsOutNotToExist(): void {
  useInitialChatHandoffStore.getState().markFailed(SCOPE, "not created");
}

function unanswered(): SentCreate {
  waiting();
  const sent = createGoesOut();
  loseStartPageAnswer(DRAFT_ID, TASK, MESSAGE);
  draftRuntimeRegistry.complete(sent.attempt);
  return sent;
}

function copyTheDraft(): void {
  forkWithStartPageOpening(DRAFT_ID, () => forkLandingDraftInPlace(DRAFT_ID));
}

/** The draft is copied while its create is out. */
function copiedWhileSending(): SentCreate {
  waiting();
  const sent = createGoesOut();
  copyTheDraft();
  return sent;
}

function copiedThenAnswerLost(): void {
  const { attempt } = copiedWhileSending();
  loseStartPageAnswer(DRAFT_ID, TASK, MESSAGE);
  draftRuntimeRegistry.complete(attempt);
}

let stopFollowing: () => void = () => undefined;

beforeEach(() => {
  signIn(USER_ID);
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftsForTests();
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
  useLandingDraftStore.getState().setDraftContent(DRAFT_ID, MESSAGE, null);
  stopFollowing = followStartPageOpenings();
});

afterEach(() => {
  stopFollowing();
  reportChatTileComposing(DRAFT_ID, false);
  clearOpeningSends();
  useStagedSandboxStore.setState({ bySurface: {} });
  useInitialChatHandoffStore.getState().resetForTests();
  useComposerDraftStore.setState({ drafts: {} });
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftsForTests();
  // A copied draft's old id stays retired in storage.
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

describe("a send no stage took", () => {
  it.each([
    ["no computer is staged", () => undefined],
    [
      "the pick is only staged",
      () => {
        useStagedSandboxStore.getState().stage(SURFACE, STAGED_NEW_TARGET);
      },
    ],
  ])("draws no chat when %s", (_name, arrange) => {
    arrange();

    send();

    expect(readStartPageOpening(DRAFT_ID)).toBeNull();
  });
});

describe("a start the stage lets go of", () => {
  it.each([
    ["Cancel", () => useStagedSandboxStore.getState().cancel(SURFACE)],
    [
      "Change shape",
      () => {
        useStagedSandboxStore.getState().stage(SURFACE, STAGED_NEW_TARGET);
      },
    ],
    [
      "Use another host",
      () => {
        void useStagedSandboxStore.getState().pick(SURFACE, null, null);
      },
    ],
  ])(
    "puts the message and then the typed text back in the composer, once: %s",
    (_name, end) => {
      waiting();

      end();

      expect(savedDraft()).toEqual(BOTH);
      expect(phase()).toEqual(ended(NOT_SENT));
      expect(readStartPageOpening(DRAFT_ID)?.typed).toBeNull();
    },
  );

  it("says which sandbox was stopped after Stop", () => {
    waiting();

    noteStartPageStopped(DRAFT_ID, "Big box");
    useStagedSandboxStore.getState().clear(SURFACE);

    expect(savedDraft()).toEqual(BOTH);
    expect(phase()).toEqual(
      ended(
        "Stopped Big box. Your message wasn't sent. It's back in the composer.",
      ),
    );
  });

  const refusals: ReadonlyArray<StagedSandboxFailure> = [
    { kind: "credits", shortfallMc: null },
    { kind: "not-sent" },
    { kind: "no-provider" },
    { kind: "timed-out", step: "booting" },
  ];

  it.each(refusals)(
    "keeps the chat up through a refusal that keeps the start: $kind",
    (failure) => {
      waiting();

      useStagedSandboxStore.getState().report(SURFACE, { failure });

      expect(phase()).toEqual({ kind: "starting" });
      expect(savedDraft()).toEqual(MESSAGE);
    },
  );

  it("adds no empty paragraph for an empty box", () => {
    waiting();
    holdStartPageText(DRAFT_ID, {
      typed: { type: "doc", content: [{ type: "paragraph" }] },
    });

    useStagedSandboxStore.getState().cancel(SURFACE);

    expect(savedDraft()).toEqual(MESSAGE);
  });

  it("ignores what the box writes after the ending", () => {
    waiting();
    useStagedSandboxStore.getState().cancel(SURFACE);

    holdStartPageText(DRAFT_ID, { typed: doc("too late") });

    expect(readStartPageOpening(DRAFT_ID)?.typed).toBeNull();
  });

  it("waits for the word being composed, and adds the finished text once", () => {
    waiting();
    reportChatTileComposing(DRAFT_ID, true);

    useStagedSandboxStore.getState().cancel(SURFACE);

    expect(phase()).toEqual({ kind: "starting" });
    expect(savedDraft()).toEqual(MESSAGE);

    holdStartPageText(DRAFT_ID, { typed: doc("and then the tests too") });
    reportChatTileComposing(DRAFT_ID, false);

    expect(savedDraft()).toEqual(
      doc("fix the login bug", "and then the tests too"),
    );
    expect(phase()).toEqual(ended(NOT_SENT));
  });
});

describe("a window that exits", () => {
  it("counts the typed text as work it would lose, until the box is emptied", () => {
    waiting();

    expect(readWindowUnsyncedEdits()).toEqual([
      {
        epicId: DRAFT_ID,
        title: "fix the login bug",
        queueSize: 0,
        isDirty: true,
        unsyncable: true,
      },
    ]);

    holdStartPageText(DRAFT_ID, {
      typed: { type: "doc", content: [{ type: "paragraph" }] },
    });

    expect(readWindowUnsyncedEdits()).toEqual([]);
  });
});

describe("a create that is out", () => {
  it("ends nothing when the stage is cleared, and gives the typed text to the new chat", () => {
    waiting();

    const { runtime } = createGoesOut();
    // A write settles work too, while the create is still out.
    runtime.beginWork()();

    expect(phase()).toEqual({ kind: "sending", task: TASK });

    deliverStartPageOpening(DRAFT_ID, TASK);

    expect(chatDraft().content).toEqual(TYPED);
    expect(chatDraft().selection).toEqual({ from: 3, to: 3 });
    expect(savedDraft()).toEqual(MESSAGE);
    expect(readStartPageOpening(DRAFT_ID)).toBeNull();
  });

  it("puts the typed text below the message, with no line, when the create fails", () => {
    waiting();
    const { attempt } = createGoesOut();

    draftRuntimeRegistry.complete(attempt);

    expect(phase()).toEqual(ended(null));
    expect(savedDraft()).toEqual(BOTH);
  });

  it("leaves the draft alone while the answer is lost", () => {
    unanswered();
    // Another task's first message writes to the same store.
    useInitialChatHandoffStore.getState().register({
      ...SCOPE,
      epicId: "epic-2",
      chatId: "chat-2",
      content: MESSAGE,
      settings: PICKED_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: false,
      messageId: "message-2",
      clientActionId: "action-2",
      createdAt: 2,
    });

    expect(phase()).toEqual({ kind: "unanswered", task: TASK });
    expect(savedDraft()).toEqual(MESSAGE);
  });

  it("gives the typed text to the chat once the task turns out to exist", () => {
    unanswered();

    taskTurnsOutToExist();

    expect(chatDraft().content).toEqual(TYPED);
    expect(savedDraft()).toEqual(MESSAGE);
    expect(readStartPageOpening(DRAFT_ID)).toBeNull();
  });

  it("gives the typed text back to the draft once the task turns out not to exist", () => {
    unanswered();

    taskTurnsOutNotToExist();

    expect(savedDraft()).toEqual(BOTH);
    expect(phase()).toEqual(ended(null));
  });
});

describe("a tab closed", () => {
  it("saves the typed text with the draft when its sandbox is still starting", () => {
    waiting();

    useLandingDraftStore.getState().closeDraft(DRAFT_ID);

    expect(savedDraft()).toEqual(BOTH);
    expect(readStartPageOpening(DRAFT_ID)).toBeNull();
  });

  describe.each([
    [
      "while the create is out",
      () => {
        waiting();
        const { attempt } = createGoesOut();
        useLandingDraftStore.getState().closeDraft(DRAFT_ID);
        return {
          succeeds: () => deliverStartPageOpening(DRAFT_ID, TASK),
          fails: () => draftRuntimeRegistry.complete(attempt),
        };
      },
    ],
    [
      "while the answer is lost",
      () => {
        unanswered();
        useLandingDraftStore.getState().closeDraft(DRAFT_ID);
        return {
          succeeds: taskTurnsOutToExist,
          fails: taskTurnsOutNotToExist,
        };
      },
    ],
  ])("%s", (_name, close) => {
    it("leaves the draft alone, and the typed text still follows the task", () => {
      const { succeeds } = close();

      expect(savedDraft()).toEqual(MESSAGE);

      succeeds();

      expect(chatDraft().content).toEqual(TYPED);
      expect(savedDraft()).toEqual(MESSAGE);
    });

    it("saves the typed text with the closed draft when no task came of it", () => {
      const { fails } = close();

      fails();

      expect(savedDraft()).toEqual(BOTH);
      expect(readStartPageOpening(DRAFT_ID)).toBeNull();
    });
  });
});

describe("a draft about to be copied", () => {
  it.each([
    ["creating", { phase: "staged", sendTaken: false }],
    ["handoff", undefined],
  ] as const)(
    "ends a start whose stage is in %s, with the text in the draft at once",
    (stagePhase, stageAfter) => {
      waiting();
      useStagedSandboxStore.getState().report(SURFACE, { phase: stagePhase });

      expect(endStartPageOpeningBeforeCopy(DRAFT_ID)).toBe(true);

      expect(savedDraft()).toEqual(BOTH);
      expect(readStartPageOpening(DRAFT_ID)).toBeNull();
      if (stageAfter === undefined)
        expect(readStagedSandbox(SURFACE)).toBeNull();
      else
        expect(readStagedSandbox(SURFACE)).toMatchObject({ sendTaken: false });
    },
  );

  it.each([
    [
      "the create is out",
      () => {
        waiting();
        createGoesOut();
      },
    ],
    ["the answer is lost", unanswered],
  ])("refuses, and changes nothing, while %s", (_name, arrange) => {
    arrange();
    const before = readStartPageOpening(DRAFT_ID);

    expect(endStartPageOpeningBeforeCopy(DRAFT_ID)).toBe(false);

    expect(readStartPageOpening(DRAFT_ID)).toBe(before);
    expect(savedDraft()).toEqual(MESSAGE);
  });
});

describe("a draft copied once its create is out", () => {
  const stands = [
    {
      stand: "answered at once",
      arrange: () => {
        const { attempt } = copiedWhileSending();
        return {
          exists: () => {
            deliverStartPageOpening(DRAFT_ID, TASK);
            draftRuntimeRegistry.complete(attempt);
          },
          fails: () => draftRuntimeRegistry.complete(attempt),
        };
      },
    },
    {
      stand: "whose answer is then lost",
      arrange: () => {
        copiedThenAnswerLost();
        return { exists: taskTurnsOutToExist, fails: taskTurnsOutNotToExist };
      },
    },
    {
      stand: "whose answer was already lost",
      arrange: () => {
        unanswered();
        copyTheDraft();
        return { exists: taskTurnsOutToExist, fails: taskTurnsOutNotToExist };
      },
    },
  ];

  it.each(
    stands.flatMap(
      ({ stand, arrange }) =>
        [
          { stand, arrange, answer: "exists", copied: MESSAGE, inChat: true },
          { stand, arrange, answer: "fails", copied: BOTH, inChat: false },
        ] as const,
    ),
  )(
    "keeps the typed text for the answer of a create $stand: the task $answer",
    ({ arrange, answer, copied, inChat }) => {
      const answers = arrange();
      const texts = () =>
        useLandingDraftStore.getState().drafts.map(({ content }) => content);
      expect(texts()).toEqual([MESSAGE]);

      answers[answer]();

      expect(texts()).toEqual([copied]);
      if (inChat) expect(chatDraft().content).toEqual(TYPED);
      else expect(chatDraft().content).not.toEqual(TYPED);
      const [{ id }] = useLandingDraftStore.getState().drafts;
      expect(id).not.toBe(DRAFT_ID);
      expect(readStartPageOpening(DRAFT_ID)).toBeNull();
      expect(readStartPageOpening(id)).toBeNull();
    },
  );

  it("keeps the typed text for the old draft when the copy is refused", () => {
    waiting();
    const { attempt } = createGoesOut();

    forkWithStartPageOpening(DRAFT_ID, () => null);

    expect(readStartPageOpening(DRAFT_ID)?.typed).toEqual(TYPED);
    draftRuntimeRegistry.complete(attempt);
    expect(savedDraft()).toEqual(BOTH);
  });
});

interface Stand {
  /** Whatever could still write for this start. */
  readonly later: () => void;
}

const STANDS: ReadonlyArray<readonly [string, () => Stand]> = [
  [
    "starting",
    () => {
      waiting();
      return {
        later: () => useStagedSandboxStore.getState().cancel(SURFACE),
      };
    },
  ],
  [
    "sending",
    () => {
      waiting();
      const { attempt } = createGoesOut();
      return {
        later: () => {
          draftRuntimeRegistry.complete(attempt);
          deliverStartPageOpening(DRAFT_ID, TASK);
        },
      };
    },
  ],
  [
    "unanswered",
    () => {
      unanswered();
      return { later: () => deliverStartPageOpening(DRAFT_ID, TASK) };
    },
  ],
  [
    "ended",
    () => {
      waiting();
      useStagedSandboxStore.getState().cancel(SURFACE);
      return {
        later: () => useStagedSandboxStore.getState().clear(SURFACE),
      };
    },
  ],
];

describe.each(STANDS)("a start that is %s", (_name, arrange) => {
  it("is forgotten by Clear local app state, and writes nothing afterwards", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const { later } = arrange();

      await main.service.clear({ requestId: "clear" });

      expect(readStartPageOpening(DRAFT_ID)).toBeNull();
      later();
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(chatDraft().content).not.toEqual(TYPED);
    } finally {
      await main.close();
    }
  });

  it("is forgotten by a change of account, and writes nothing afterwards", () => {
    const { later } = arrange();

    signIn("user-2");
    currentDraftOwner();

    expect(readStartPageOpening(DRAFT_ID)).toBeNull();
    const drafts = useLandingDraftStore.getState().drafts;
    later();
    expect(useLandingDraftStore.getState().drafts).toBe(drafts);
    expect(chatDraft().content).not.toEqual(TYPED);
  });
});
