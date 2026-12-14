/**
 * A new task opened before the environment directory answered is marked with
 * an environment that is provisional. Its Send waits for the directory, a few
 * seconds at most, so the task is created under the environment the directory
 * gives it. The composer, its real send actions and the real draft store are
 * under test; the create request is the harness's.
 */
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
import type { JsonContent } from "@traycer/protocol/common/registry";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  LANDING_SURFACE,
  editComposerContent,
  mountComposer,
  mountComposerWithPendingFrame,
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
  return { kind: "task", environment, badgeColor: null };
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
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
});

describe("the pending conversation opened by Send", () => {
  it("shows the message and accepts a follow-up while the environment is unresolved", async () => {
    world.owner = TEAM_OWNER;
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, false);
    markNewDraftAsNewTask(DRAFT_ID);
    mountComposerWithPendingFrame(DRAFT_ID);
    await prepareComposerContent();
    vi.useFakeTimers();
    createEpic.mockImplementation(() => new Promise(() => undefined));

    press();
    expect(
      screen.getByRole("region", { name: "Task conversation" }).textContent,
    ).toContain("hello");
    expect(createEpic).not.toHaveBeenCalled();
    const followUp = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Write a follow-up",
    });
    fireEvent.change(followUp, { target: { value: "another detail" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue follow-up" }));
    expect(screen.getByText("another detail")).toBeTruthy();
    expect(followUp.value).toBe("");

    act(() => {
      publish(TEAM, true);
    });
    await advance(0);
    expect(createEpic).toHaveBeenCalledTimes(1);
    expect(sentOwner()).toEqual({ kind: "team", teamId: "org-acme" });
    expect(screen.getByText("another detail")).toBeTruthy();
  });

  it("retries a refused create and can return to editing after another refusal", async () => {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    publish(PERSONAL, true);
    markNewDraftAsNewTask(DRAFT_ID);
    mountComposerWithPendingFrame(DRAFT_ID);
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
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    expect(
      screen.queryByRole("region", { name: "Task conversation" }),
    ).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Submit landing" })
        .disabled,
    ).toBe(false);
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === DRAFT_ID);
    if (draft === undefined) throw new Error("expected the retained draft");
    expect(extractPlainTextFromComposerJSONContent(draft.content)).toBe(
      "hello",
    );
  });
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
