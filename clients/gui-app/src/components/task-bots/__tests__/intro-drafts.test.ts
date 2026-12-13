import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  forgetChatGreeting,
  readChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";
import {
  introDraftAdmission,
  introDraftMarkedAs,
  introDraftMarker,
  introDraftNames,
  landIntroDraft,
  landIntroDraftWithoutChat,
  openIntroDraft,
  type IntroAdmissionHost,
  type IntroAdmissionSandbox,
  type IntroDraftEnvironment,
} from "../intro-drafts";
import { NEW_FACTORY_SCRIPT } from "../intro-scripts";

/** The app's own computer, where the app's own group keeps its tasks. */
const HOST_B = "host-b";
const HOST_A = "host-a";
const UNNAMED = "host-unnamed";

const labels = vi.hoisted(() => new Map<string, string>());

// The directory the list's groups are named from.
vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readHostDirectoryEntry: (hostId: string) => {
      const label = labels.get(hostId);
      return label === undefined ? null : { hostId, label };
    },
  }),
);
// The composer's host when a draft opens.
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
}));
// The new-draft navigation: the test makes the draft it would have made.
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  navigateToTabIntent: () => undefined,
}));

const navigate: UseNavigateResult<string> = vi.fn();

function localGroup(hostId: string): IntroDraftEnvironment {
  return { id: `local:${hostId}`, bucket: "local", ownerId: null, hostId };
}

/** A new task opened under `environment`, as the list's New task opens it. */
function openNewTask(environment: IntroDraftEnvironment): string {
  openIntroDraft(
    navigate,
    {
      kind: "task",
      environment,
      badgeColor: null,
    },
    undefined,
    false,
  );
  return useLandingDraftStore.getState().createDraft(null);
}

function pickedHost(hostId: string): IntroAdmissionHost {
  return hostOwnedBy(hostId, { kind: "user", id: "user-1" });
}

function hostOwnedBy(
  hostId: string,
  owner: IntroAdmissionHost["owner"],
): IntroAdmissionHost {
  return {
    hostId,
    owner,
    isThisComputer: hostId === HOST_B,
    makesFactories: null,
  };
}

const PERSONAL_SANDBOX: IntroAdmissionSandbox = { teamId: null };

const PERSONAL: IntroDraftEnvironment = {
  id: "personal",
  bucket: "personal",
  ownerId: null,
  hostId: null,
};

const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

const IMAGE_ONLY: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "image-1",
            fileName: "a.png",
            mimeType: "image/png",
            size: 1,
            hash: "hash-1",
          },
        },
      ],
    },
  ],
};

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "U", email: "u@example.com" },
      { userId, username: "U" },
      [],
    );
}

function rowOf(draftId: string): LandingDraftTab | undefined {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
}

/** A new task (or factory) opened under Personal while `user-1` is signed in. */
function openPersonal(kind: "task" | "factory"): string {
  openIntroDraft(
    navigate,
    {
      kind,
      environment: PERSONAL,
      badgeColor: kind === "factory" ? "green" : null,
    },
    undefined,
    false,
  );
  return useLandingDraftStore.getState().createDraft(null);
}

beforeEach(() => {
  labels.clear();
  labels.set(HOST_A, "Ada's Mac");
  labels.set(HOST_B, "Bo's PC");
  labels.set(UNNAMED, UNNAMED);
});

afterEach(() => {
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
  usePendingSandboxSendStore.setState({ sends: {} });
  forgetChatGreeting("chat-1");
  useAuthStore.getState().setSignedOut();
});

describe("the list's New task and New factory draft", () => {
  it("carries its marker on its own row: kind, environment, colour, when it opened, the account and the composer's host", () => {
    signIn("user-1");
    const before = Date.now();

    const draftId = openPersonal("factory");

    const intro = rowOf(draftId)?.intro;
    expect(intro?.openedAt).toBeGreaterThanOrEqual(before);
    expect(intro).toEqual({
      kind: "factory",
      environment: PERSONAL,
      badgeColor: "green",
      openedAt: intro?.openedAt,
      accountId: "user-1",
      hostId: "host-a",
    });
  });

  it("is deleted on close only while empty: typed or image-only, it stays closed with its marker", () => {
    signIn("user-1");
    const empty = openPersonal("task");
    useLandingDraftStore.getState().closeDraft(empty);
    expect(rowOf(empty)).toBeUndefined();

    for (const content of [TYPED, IMAGE_ONLY]) {
      const draftId = openPersonal("task");
      useLandingDraftStore.getState().setDraftContent(draftId, content, null);

      useLandingDraftStore.getState().closeDraft(draftId);

      expect(rowOf(draftId)?.closed).toBe(true);
      expect(rowOf(draftId)?.intro?.kind).toBe("task");
    }
  });

  it("is hidden, and kept, while another account is signed in, and cannot be sent; back with its own account", () => {
    signIn("user-1");
    const draftId = openPersonal("task");
    useLandingDraftStore.getState().setDraftContent(draftId, TYPED, null);

    signIn("user-2");

    const row = rowOf(draftId);
    if (row === undefined) throw new Error("expected the draft kept");
    expect(isOpenLandingDraft(row)).toBe(false);
    expect(useLandingDraftStore.getState().activeDraftId).not.toBe(draftId);
    expect(introDraftAdmission({ draftId, host: null, sandbox: null })).toMatch(
      /another account/,
    );

    signIn("user-1");

    const back = rowOf(draftId);
    if (back === undefined) throw new Error("expected the draft kept");
    expect(isOpenLandingDraft(back)).toBe(true);
    expect(introDraftAdmission({ draftId, host: null, sandbox: null })).toBe(
      null,
    );
  });

  it("lands a factory with the greeting and leaves the draft, marker and all, to the landing", () => {
    signIn("user-1");
    const draftId = openPersonal("factory");
    const intro = introDraftMarker(draftId);
    const openedAt = rowOf(draftId)?.intro?.openedAt;

    landIntroDraft({
      intro,
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-a",
    });

    expect(readChatGreeting("chat-1")).toMatchObject({
      taskId: "epic-1",
      script: "factory",
      at: openedAt,
    });
    expect(rowOf(draftId)?.intro).toEqual(intro);
  });

  it("lands a new task with no greeting, since it opened on none", () => {
    signIn("user-1");
    const draftId = openPersonal("task");
    const intro = introDraftMarker(draftId);

    landIntroDraft({
      intro,
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-a",
    });

    expect(readChatGreeting("chat-1")).toBeNull();
    expect(rowOf(draftId)?.intro).toEqual(intro);
  });

  it("lands as what was sent though the draft was marked anew since, and keeps the new marker", () => {
    signIn("user-1");
    const draftId = openPersonal("task");
    const sent = introDraftMarker(draftId);
    if (sent === null) throw new Error("expected a marker");
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      ...sent,
      kind: "factory",
      badgeColor: "green",
    });

    landIntroDraft({
      intro: sent,
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-a",
    });

    expect(readChatGreeting("chat-1")).toBeNull();
    expect(rowOf(draftId)?.intro?.kind).toBe("factory");
  });

  it("greets from the marker taken at send though the draft has none by the time the task lands", () => {
    signIn("user-1");
    const draftId = openPersonal("factory");
    const sent = introDraftMarker(draftId);
    useLandingDraftStore.getState().setDraftIntro(draftId, null);

    landIntroDraft({
      intro: sent,
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-a",
    });

    expect(readChatGreeting("chat-1")).toMatchObject({
      taskId: "epic-1",
      script: "factory",
    });
  });

  describe("a sandbox's first chat", () => {
    /** Hands `draftId`'s text to a sandbox, then lands the task without a chat. */
    function landOnSandbox(draftId: string): LandingDraftIntro | null {
      const intro = introDraftMarker(draftId);
      // The handoff takes the draft's row with its text.
      useLandingDraftStore.getState().deleteDraft(draftId);
      usePendingSandboxSendStore.getState().add({
        id: "send-1",
        userId: "user-1",
        epicId: "epic-1",
        request: { kind: "chat", parentId: null, placement: null },
        content: MESSAGE_CONTENT,
        text: "Hello",
        settings: PICKED_SETTINGS,
        createdAt: 1,
        epicConfirmed: true,
        delivery: null,
      });

      landIntroDraftWithoutChat({ intro, epicId: "epic-1", hostId: "host-a" });
      expect(readChatGreeting("chat-1")).toBeNull();

      // The sandbox accepts it: the first chat is known.
      usePendingSandboxSendStore.setState((state) => ({
        sends: Object.fromEntries(
          Object.entries(state.sends).map(([id, send]) => [
            id,
            {
              ...send,
              delivery: {
                chatId: "chat-1",
                hostId: "host-s",
                sandboxId: "sandbox-1",
                readySeconds: 1,
              },
            },
          ]),
        ),
      }));
      return intro;
    }

    it("is greeted when it arrives for a factory, from the marker taken as the text was handed over", () => {
      signIn("user-1");
      const intro = landOnSandbox(openPersonal("factory"));

      expect(readChatGreeting("chat-1")).toMatchObject({
        taskId: "epic-1",
        script: "factory",
        at: intro?.openedAt,
      });
    });

    it("is not greeted for a new task", () => {
      signIn("user-1");
      landOnSandbox(openPersonal("task"));

      expect(readChatGreeting("chat-1")).toBeNull();
    });
  });
});

describe("the names a draft's task and first bot are created with", () => {
  const CHOICE = NEW_FACTORY_SCRIPT.choices[0];

  it("come from the greeting's choice for a new factory", () => {
    signIn("user-1");
    const draftId = openPersonal("factory");

    expect(introDraftNames(draftId, CHOICE.label)).toEqual({
      task: CHOICE.task,
      bot: CHOICE.bot,
    });
  });

  it("stay untitled for a new factory's own words", () => {
    signIn("user-1");
    const draftId = openPersonal("factory");

    expect(introDraftNames(draftId, "Fix a bug")).toEqual({
      task: "",
      bot: "",
    });
  });

  it("stay untitled for a new task, even when its words match a former task choice", () => {
    signIn("user-1");
    const draftId = openPersonal("task");

    expect(introDraftNames(draftId, "Fix a bug")).toEqual({
      task: "",
      bot: "",
    });
  });
});

describe("a new task started in a computer's own group", () => {
  it("is refused on any other computer, naming the group's computer as the group does", () => {
    const draftId = openNewTask(localGroup(HOST_A));

    expect(
      introDraftAdmission({ draftId, host: pickedHost(HOST_B), sandbox: null }),
    ).toBe("This task is kept on Ada's Mac. Pick Ada's Mac.");
  });

  it("is admitted on the group's own computer, even when that is not this one", () => {
    const draftId = openNewTask(localGroup(HOST_A));

    expect(
      introDraftAdmission({ draftId, host: pickedHost(HOST_A), sandbox: null }),
    ).toBeNull();
  });

  it("is admitted on this computer for the app's own group, and refused elsewhere naming it", () => {
    const draftId = openNewTask(localGroup(HOST_B));

    expect(
      introDraftAdmission({ draftId, host: pickedHost(HOST_B), sandbox: null }),
    ).toBeNull();
    expect(
      introDraftAdmission({ draftId, host: pickedHost(HOST_A), sandbox: null }),
    ).toBe("This task is kept on Bo's PC. Pick Bo's PC.");
  });

  it("never runs on a sandbox, naming the group's computer", () => {
    const draftId = openNewTask(localGroup(HOST_A));

    expect(
      introDraftAdmission({
        draftId,
        host: pickedHost(HOST_A),
        sandbox: PERSONAL_SANDBOX,
      }),
    ).toBe("This task is kept on Ada's Mac, so it can't run on a sandbox.");
  });

  it("says the host while the group's computer has no name", () => {
    const draftId = openNewTask(localGroup(UNNAMED));

    expect(
      introDraftAdmission({ draftId, host: pickedHost(HOST_B), sandbox: null }),
    ).toBe("This task is kept on the host. Pick the host.");
  });

  it("is refused on a team's computer, which makes every task it creates the team's, naming the computer and the team", () => {
    const draftId = openNewTask(localGroup(HOST_A));
    const team = hostOwnedBy(HOST_A, { kind: "team", id: "t1", name: "Acme" });

    expect(introDraftAdmission({ draftId, host: team, sandbox: null })).toBe(
      "Ada's Mac belongs to Acme. Start this task under Acme instead.",
    );
  });

  it("says this computer, not a name, when the group has no computer recorded", () => {
    const draftId = openNewTask({
      id: "local",
      bucket: "local",
      ownerId: null,
      hostId: null,
    });
    const team = {
      ...hostOwnedBy(HOST_B, { kind: "team", id: "t1", name: "Acme" }),
      isThisComputer: true,
    };

    expect(introDraftAdmission({ draftId, host: team, sandbox: null })).toBe(
      "This computer belongs to Acme. Start this task under Acme instead.",
    );
  });

  it("waits for the computer's owner to be read rather than guess it", () => {
    const draftId = openNewTask(localGroup(HOST_A));

    expect(
      introDraftAdmission({
        draftId,
        host: hostOwnedBy(HOST_A, { kind: "unknown" }),
        sandbox: null,
      }),
    ).toBe(
      "Couldn't check who this computer belongs to. Try again in a moment.",
    );
  });

  it("waits for a computer to be picked before saying anything about one", () => {
    const draftId = openNewTask(localGroup(HOST_A));

    expect(introDraftAdmission({ draftId, host: null, sandbox: null })).toBe(
      null,
    );
  });
});

describe("a new task sent under a provisional environment", () => {
  const TEAM_ENVIRONMENT: IntroDraftEnvironment = {
    id: "env-acme",
    bucket: "team",
    ownerId: "team-acme",
    hostId: null,
  };

  it("is still marked as sent once its environment is confirmed meanwhile", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const sent = {
      kind: "task" as const,
      environment: PERSONAL,
      badgeColor: null,
      openedAt: 1,
      accountId: null,
      hostId: null,
      provisional: true as const,
    };
    useLandingDraftStore.getState().setDraftIntro(draftId, sent);

    const { provisional: _provisional, ...confirmed } = sent;
    useLandingDraftStore
      .getState()
      .setDraftIntro(draftId, { ...confirmed, environment: TEAM_ENVIRONMENT });

    expect(introDraftMarkedAs(draftId, sent)).toBe(true);
  });

  it("is not marked as sent once it is marked anew as something else", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const sent = {
      kind: "task" as const,
      environment: PERSONAL,
      badgeColor: null,
      openedAt: 1,
      accountId: null,
      hostId: null,
      provisional: true as const,
    };
    useLandingDraftStore.getState().setDraftIntro(draftId, sent);

    useLandingDraftStore
      .getState()
      .setDraftIntro(draftId, { ...sent, kind: "factory", openedAt: 2 });

    expect(introDraftMarkedAs(draftId, sent)).toBe(false);
  });
});
