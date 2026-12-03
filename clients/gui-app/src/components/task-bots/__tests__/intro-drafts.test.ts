import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  introDraftAdmission,
  openIntroDraft,
  type IntroAdmissionHost,
  type IntroAdmissionSandbox,
  type IntroDraftEnvironment,
} from "../intro-drafts";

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
  openIntroDraft(navigate, {
    kind: "task",
    environment,
    badgeColor: null,
  });
  return useLandingDraftStore.getState().createDraft(null);
}

function pickedHost(hostId: string): IntroAdmissionHost {
  return {
    hostId,
    owner: { kind: "unknown" },
    isThisComputer: hostId === HOST_B,
    makesFactories: null,
  };
}

const PERSONAL_SANDBOX: IntroAdmissionSandbox = { teamId: null };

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

  it("waits for a computer to be picked before saying anything about one", () => {
    const draftId = openNewTask(localGroup(HOST_A));

    expect(introDraftAdmission({ draftId, host: null, sandbox: null })).toBe(
      null,
    );
  });
});
