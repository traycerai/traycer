import { afterEach, describe, expect, it, vi } from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useAuthStore, type EpicShareableTeam } from "@/stores/auth/auth-store";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  introDraftAdmission,
  introDraftMarkedAs,
  openIntroDraft,
  type IntroAdmissionSandbox,
  type IntroHostOwner,
} from "../intro-drafts";

// The composer's host when a draft opens.
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
  readComposerPickSnapshot: () => "host-a",
  readComposerPlacementSnapshot: () => ({ hostId: "host-a", byRule: false }),
}));
// The new-draft navigation: the test makes the draft it would have made.
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  navigateToTabIntent: () => undefined,
}));

const navigate: UseNavigateResult<string> = vi.fn();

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

function team(teamId: string): EpicShareableTeam {
  return { teamId, slug: teamId, avatarUrl: null };
}

function signIn(userId: string, teams: ReadonlyArray<EpicShareableTeam>): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "U", email: "u@example.com" },
      { userId, username: "U" },
      teams,
    );
}

function rowOf(draftId: string): LandingDraftTab | undefined {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
}

/** A new task opened while `user-1` is signed in. */
function openNewTask(): string {
  openIntroDraft(navigate, undefined);
  return useLandingDraftStore.getState().createDraft(null);
}

afterEach(() => {
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
  useAuthStore.getState().setSignedOut();
});

describe("the list's New task draft", () => {
  it("carries its marker on its own row: kind, when it opened, the account and the composer's host", () => {
    signIn("user-1", []);
    const before = Date.now();

    const draftId = openNewTask();

    const intro = rowOf(draftId)?.intro;
    expect(intro?.openedAt).toBeGreaterThanOrEqual(before);
    expect(intro).toEqual({
      kind: "task",
      badgeColor: null,
      openedAt: intro?.openedAt,
      accountId: "user-1",
      hostId: "host-a",
    });
  });

  it("is deleted on close only while empty: typed or image-only, it stays closed with its marker", () => {
    signIn("user-1", []);
    const empty = openNewTask();
    useLandingDraftStore.getState().closeDraft(empty);
    expect(rowOf(empty)).toBeUndefined();

    for (const content of [TYPED, IMAGE_ONLY]) {
      const draftId = openNewTask();
      useLandingDraftStore.getState().setDraftContent(draftId, content, null);

      useLandingDraftStore.getState().closeDraft(draftId);

      expect(rowOf(draftId)?.closed).toBe(true);
      expect(rowOf(draftId)?.intro?.kind).toBe("task");
    }
  });

  it("leaves memory while another account is signed in and comes back with its text and marker; a row marked for another account cannot be sent", () => {
    signIn("user-1", []);
    const draftId = openNewTask();
    useLandingDraftStore.getState().setDraftContent(draftId, TYPED, null);
    const marker = rowOf(draftId)?.intro;

    signIn("user-2", []);

    expect(rowOf(draftId)).toBeUndefined();
    expect(useLandingDraftStore.getState().activeDraftId).not.toBe(draftId);
    const foreignId = openNewTask();
    const foreign = rowOf(foreignId)?.intro;
    if (foreign === undefined) throw new Error("expected a marked draft");
    useLandingDraftStore
      .getState()
      .setDraftIntro(foreignId, { ...foreign, accountId: "user-1" });
    expect(
      introDraftAdmission({
        draftId: foreignId,
        hostOwner: null,
        sandbox: null,
      }),
    ).toMatch(/another account/);
    useLandingDraftStore.getState().deleteDraft(foreignId);

    signIn("user-1", []);

    const back = rowOf(draftId);
    if (back === undefined) throw new Error("expected the draft back");
    expect(back.content).toEqual(TYPED);
    expect(back.intro).toEqual(marker);
    expect(isOpenLandingDraft(back)).toBe(true);
    expect(
      introDraftAdmission({ draftId, hostOwner: null, sandbox: null }),
    ).toBe(null);
  });
});

describe("a new task's admission follows the computer it is sent on", () => {
  const OWN: IntroHostOwner = { kind: "user", id: "user-1" };
  const STRANGER: IntroHostOwner = { kind: "user", id: "user-2" };
  const ACME: IntroHostOwner = { kind: "team", id: "acme", name: "Acme" };
  const FORMER: IntroHostOwner = { kind: "team", id: "left", name: "Left" };
  const PERSONAL_SANDBOX: IntroAdmissionSandbox = { teamId: null };
  const ACME_SANDBOX: IntroAdmissionSandbox = { teamId: "acme" };

  const NOT_YOURS =
    "This computer isn't yours. Pick one of your own computers.";
  const OWNER_UNKNOWN =
    "Couldn't check who this computer belongs to. Try again in a moment.";
  const LEFT_THE_TEAM = "You're no longer in this team.";
  const SANDBOX_NEEDS_OWN_COMPUTER =
    "To use this sandbox, pick one of your own computers.";

  const cases: ReadonlyArray<{
    readonly name: string;
    readonly hostOwner: IntroHostOwner | null;
    readonly sandbox: IntroAdmissionSandbox | null;
    readonly refusal: string | null;
  }> = [
    {
      name: "waits for a computer to be picked before saying anything about one",
      hostOwner: null,
      sandbox: null,
      refusal: null,
    },
    {
      name: "is admitted on the person's own computer",
      hostOwner: OWN,
      sandbox: null,
      refusal: null,
    },
    {
      name: "is admitted on a computer of a team the person is in",
      hostOwner: ACME,
      sandbox: null,
      refusal: null,
    },
    {
      name: "waits for the computer's owner to be read rather than guess it",
      hostOwner: { kind: "unknown" },
      sandbox: null,
      refusal: OWNER_UNKNOWN,
    },
    {
      name: "is refused on someone else's computer",
      hostOwner: STRANGER,
      sandbox: null,
      refusal: NOT_YOURS,
    },
    {
      name: "is refused on a computer of a team the person has left",
      hostOwner: FORMER,
      sandbox: null,
      refusal: LEFT_THE_TEAM,
    },
    {
      name: "is refused on a sandbox of a team the person has left, before a computer is picked",
      hostOwner: null,
      sandbox: { teamId: "left" },
      refusal: LEFT_THE_TEAM,
    },
    {
      name: "is refused on a team's computer with a personal sandbox staged",
      hostOwner: ACME,
      sandbox: PERSONAL_SANDBOX,
      refusal: SANDBOX_NEEDS_OWN_COMPUTER,
    },
    {
      name: "is refused on one team's computer with another team's sandbox staged",
      hostOwner: ACME,
      sandbox: { teamId: "globex" },
      refusal: SANDBOX_NEEDS_OWN_COMPUTER,
    },
    {
      name: "is admitted on the person's own computer with a team's sandbox staged",
      hostOwner: OWN,
      sandbox: ACME_SANDBOX,
      refusal: null,
    },
    {
      name: "is admitted on a team's computer with that team's sandbox staged",
      hostOwner: ACME,
      sandbox: ACME_SANDBOX,
      refusal: null,
    },
  ];

  it.each(cases)("$name", ({ hostOwner, sandbox, refusal }) => {
    signIn("user-1", [team("acme"), team("globex")]);
    const draftId = openNewTask();

    expect(introDraftAdmission({ draftId, hostOwner, sandbox })).toBe(refusal);
  });

  it("leaves an unmarked draft alone, whatever it is sent on", () => {
    signIn("user-1", []);
    const draftId = useLandingDraftStore.getState().createDraft(null);

    expect(
      introDraftAdmission({ draftId, hostOwner: STRANGER, sandbox: null }),
    ).toBeNull();
  });
});

describe("the marker a new task was sent under", () => {
  const SENT = {
    kind: "task" as const,
    badgeColor: null,
    openedAt: 1,
    accountId: null,
    hostId: null,
  };

  it("still marks the draft as sent while it is unchanged", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftIntro(draftId, SENT);

    expect(introDraftMarkedAs(draftId, SENT)).toBe(true);
  });

  it("is not marked as sent once it is marked anew", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftIntro(draftId, SENT);

    useLandingDraftStore
      .getState()
      .setDraftIntro(draftId, { ...SENT, openedAt: 2 });

    expect(introDraftMarkedAs(draftId, SENT)).toBe(false);
  });
});
