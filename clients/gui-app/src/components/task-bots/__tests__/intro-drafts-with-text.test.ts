import {
  setDesktopLandingAdmission,
  clearDesktopLandingAdmission,
} from "@/stores/tabs/desktop-landing-admission";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  BASE_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  pickComposerHost,
  readComposerHostIdSnapshot,
} from "@/lib/composer/composer-host-snapshot";
import { installNewTaskHostReader } from "@/lib/composer/new-task-host-reader";
import { draftTabIntent } from "@/lib/tab-navigation/intents";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import {
  registerNewTaskTarget,
  startNewTask,
} from "../new-conversation-actions";
import { isIntroDraft, openIntroDraftWithText } from "../intro-drafts";

const activateTabIntent = vi.hoisted(() => vi.fn(() => true));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent,
}));

const navigate: UseNavigateResult<string> = vi.fn();

const TYPED: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Typed before" }] },
  ],
};

/** The draft that isn't `known`: the one the last press opened. */
function draftBeside(known: string) {
  const added = useLandingDraftStore
    .getState()
    .drafts.filter((draft) => draft.id !== known);
  expect(added).toHaveLength(1);
  return added[0];
}

beforeEach(() => {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
});

afterEach(() => {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useSurfaceHostSelectionStore.setState(
    useSurfaceHostSelectionStore.getInitialState(),
    true,
  );
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  activateTabIntent.mockClear();
});

describe("a new task opened with text", () => {
  it("keeps a service prompt and its computers only for the requesting account", () => {
    onTestFinished(clearDesktopLandingAdmission);
    setDesktopLandingAdmission({ accountScoped: true, applied: null });
    startNewTask({ replace: false, text: "Before the shell mounted" });
    openIntroDraftWithText(navigate, "Private request", ["host-a"]);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-2", userName: "V", email: "v@example.com" },
        { userId: "user-2", username: "V" },
        [],
      );
    onTestFinished(registerNewTaskTarget({ navigate }));
    openIntroDraftWithText(navigate, "Add a webhook", ["host-b"]);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    setDesktopLandingAdmission({ accountScoped: true, applied: 2 });
    setDesktopLandingAdmission({ accountScoped: true, applied: 2 });
    expect(activateTabIntent).toHaveBeenCalledTimes(1);
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      {
        intro: { accountId: "user-2", hostId: "host-b" },
        content: { content: [{ content: [{ text: "Add a webhook" }] }] },
      },
    ]);
  });

  it.each(["Add yourself to Discord, in Acme HQ.", "Add yourself to Discord."])(
    "opens a fresh Start page Discord wish: %s",
    (text) => {
      pickComposerHost("host-a");
      const typed = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(typed, TYPED, null);
      useLandingDraftStore.getState().setDraftIntro(typed, {
        kind: "task",
        badgeColor: null,
        openedAt: 1,
        accountId: "user-1",
        hostId: "host-a",
      });

      openIntroDraftWithText(navigate, text, null);

      const fresh = draftBeside(typed);
      expect(fresh.content).toEqual({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      });
      expect(fresh.selection).toEqual({ from: 1, to: text.length + 1 });
      expect(isIntroDraft(fresh.id)).toBe(true);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === typed)?.content,
      ).toEqual(TYPED);
      expect(activateTabIntent).toHaveBeenCalledExactlyOnceWith(
        navigate,
        draftTabIntent(fresh.id),
        undefined,
      );
    },
  );

  it("leaves the composer's computer when it is in the list", () => {
    pickComposerHost("host-b");

    openIntroDraftWithText(navigate, "Add a webhook: ", ["host-a", "host-b"]);

    expect(readComposerHostIdSnapshot(null)).toBe("host-b");
  });

  it("picks the first usable computer of the list when the composer's is not in it", () => {
    recordNegotiatedHostManifest(
      "host-older",
      manifestOf(BASE_COMPUTER_METHODS, {}),
    );
    pickComposerHost("host-elsewhere");

    openIntroDraftWithText(navigate, "Add a webhook: ", [
      "host-older",
      "host-a",
      "host-b",
    ]);

    expect(readComposerHostIdSnapshot(null)).toBe("host-a");
  });

  it("keeps the sandbox the composer chose by itself once it would choose another", () => {
    onTestFinished(() =>
      installNewTaskHostReader(() => ({ hostId: null, tier: null })),
    );
    installNewTaskHostReader(() => ({ hostId: "sandbox-a", tier: "sandbox" }));

    openIntroDraftWithText(navigate, "Add a webhook: ", [
      "host-a",
      "sandbox-a",
    ]);
    installNewTaskHostReader(() => ({ hostId: "sandbox-b", tier: "sandbox" }));

    expect(readComposerHostIdSnapshot(null)).toBe("sandbox-a");
  });
});
