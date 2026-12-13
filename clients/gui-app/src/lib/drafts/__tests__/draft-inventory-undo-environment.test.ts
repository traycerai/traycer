import { afterEach, describe, expect, it } from "vitest";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { deleteLandingDraftRow } from "@/lib/drafts/draft-inventory-actions";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  introDraftAdmission,
  introDraftOwnerNow,
} from "@/components/task-bots/intro-drafts";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import {
  collectUnadoptedLandingDrafts,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

const TEAM = { teamId: "team-1", slug: "acme", avatarUrl: null };
const TEAM_OWNER = { teamId: TEAM.teamId, slug: TEAM.slug };

function press(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };
}

function intro(
  kind: "task" | "factory",
  environment: LandingDraftIntro["environment"],
  provisional: boolean,
): LandingDraftIntro {
  return {
    kind,
    environment,
    badgeColor: null,
    openedAt: 1,
    accountId: null,
    hostId: null,
    ...(provisional ? { provisional: true as const } : {}),
  };
}

const PERSONAL = {
  id: "personal",
  bucket: "personal" as const,
  ownerId: null,
  hostId: null,
};
const TEAM_ENV = {
  id: TEAM.teamId,
  bucket: "team" as const,
  ownerId: TEAM.teamId,
  hostId: null,
};
const LOCAL = {
  id: "local:host-a",
  bucket: "local" as const,
  ownerId: null,
  hostId: "host-a",
};

/** A marked draft with text, deleted through the production delete, then undone. */
function deleteAndUndo(marker: LandingDraftIntro): {
  readonly oldId: string;
  readonly restored: LandingDraftTab;
} {
  const store = useLandingDraftStore.getState();
  const oldId = store.createDraft(null);
  store.setDraftContent(
    oldId,
    {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
    },
    null,
  );
  store.setDraftIntro(oldId, marker);
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === oldId);
  if (draft === undefined) throw new Error("expected a draft");
  const outcome = deleteLandingDraftRow(draft, null, null);
  if (!outcome.deleted || outcome.undo === null) {
    throw new Error("expected an undoable delete");
  }
  expect(outcome.undo(press())).toBe(true);
  const restored = useLandingDraftStore.getState().drafts.at(0);
  if (restored === undefined) throw new Error("expected a restored draft");
  return { oldId, restored };
}

const teamHost = {
  hostId: "h-team",
  owner: { kind: "team" as const, id: TEAM.teamId, name: "acme" },
  isThisComputer: true,
  makesFactories: true,
};

afterEach(() => {
  resetLandingDraftRetirementsForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useAuthStore.setState({ shareableTeams: [] });
  window.localStorage.clear();
});

describe("Undo of a deleted new task or factory keeps its environment", () => {
  const cases = [
    ["Personal task", "task", PERSONAL, false],
    ["Personal factory", "factory", PERSONAL, false],
    ["team task", "task", TEAM_ENV, false],
    ["team factory", "factory", TEAM_ENV, false],
    ["computer-only task", "task", LOCAL, false],
    ["computer-only factory", "factory", LOCAL, false],
    ["provisional Personal task", "task", PERSONAL, true],
    ["provisional team task", "task", TEAM_ENV, true],
  ] as const;

  it.each(cases)(
    "%s comes back with the same marker, on this device only",
    (_name, kind, environment, provisional) => {
      useAuthStore.setState({ shareableTeams: [TEAM] });
      const marker = intro(kind, environment, provisional);
      const { oldId, restored } = deleteAndUndo(marker);

      expect(restored.id).not.toBe(oldId);
      expect(restored.intro).toEqual(marker);
      expect(restored.intro?.provisional).toBe(provisional ? true : undefined);
      expect(
        collectUnadoptedLandingDrafts().map((draft) => draft.id),
      ).not.toContain(restored.id);
    },
  );

  it("a restored Personal draft still sends as Personal under a team composer", () => {
    useAuthStore.setState({ shareableTeams: [TEAM] });
    const { restored } = deleteAndUndo(intro("task", PERSONAL, false));

    expect(introDraftOwnerNow(restored.id, TEAM_OWNER)).toBeNull();
    expect(
      introDraftAdmission({
        draftId: restored.id,
        host: teamHost,
        sandbox: null,
      }),
    ).toBe("This computer belongs to acme. Pick one of your own computers.");
  });

  it("a restored team draft still sends to its team with no composer owner", () => {
    useAuthStore.setState({ shareableTeams: [TEAM] });
    const { restored } = deleteAndUndo(intro("factory", TEAM_ENV, false));

    expect(introDraftOwnerNow(restored.id, null)).toEqual(TEAM_OWNER);
  });

  it("a restored computer-only draft sends with no owner and refuses another computer", () => {
    useAuthStore.setState({ shareableTeams: [TEAM] });
    const { restored } = deleteAndUndo(intro("task", LOCAL, false));

    expect(introDraftOwnerNow(restored.id, TEAM_OWNER)).toBeNull();
    expect(introDraftOwnerNow(restored.id, null)).toBeNull();
    expect(
      introDraftAdmission({
        draftId: restored.id,
        host: teamHost,
        sandbox: null,
      }),
    ).toMatch(/^This task is kept on /);
  });
});
