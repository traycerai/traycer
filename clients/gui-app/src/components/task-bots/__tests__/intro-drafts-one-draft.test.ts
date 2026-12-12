import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  openIntroDraft,
  type IntroDraftEnvironment,
  type IntroDraftKind,
} from "../intro-drafts";

vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
}));
// The navigation the list's button makes, without a router: the same tab
// command the router-bound controller runs for an id-less new draft or for
// an existing one.
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  navigateToTabIntent: (
    _navigate: unknown,
    intent: { readonly kind: string; readonly draftId?: string },
  ) => {
    if (intent.kind === "draft") {
      tabCommandCoordinator.activateTab({
        kind: "draft",
        draftId: intent.draftId ?? null,
        settings: null,
        create: false,
      });
    } else {
      tabCommandCoordinator.activateTab({
        kind: "draft",
        draftId: null,
        settings: null,
        create: true,
      });
    }
  },
}));

const navigate: UseNavigateResult<string> = vi.fn();

const PERSONAL: IntroDraftEnvironment = {
  id: "personal",
  bucket: "personal",
  ownerId: null,
  hostId: null,
};

const TYPED: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Typed before" }] },
  ],
};

function openNew(kind: IntroDraftKind): void {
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
}

function openRows(): LandingDraftTab[] {
  return useLandingDraftStore.getState().drafts.filter(isOpenLandingDraft);
}

function resetStores(): void {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  resetLandingDraftRetirementsForTests();
  __resetTabSyncCoordinatorForTesting();
}

beforeEach(() => {
  resetStores();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
});

afterEach(() => {
  resetStores();
  useAuthStore.getState().setSignedOut();
});

describe("New task and New factory share the device's one draft tab", () => {
  it.each([
    { from: "task", to: "factory" },
    { from: "factory", to: "task" },
  ] as const)(
    "a $to opened over a $from with text moves that $from to the Drafts control and opens a fresh $to",
    ({ from, to }) => {
      openNew(from);
      const [first] = openRows();
      useLandingDraftStore.getState().setDraftContent(first.id, TYPED, null);

      openNew(to);

      const [only] = openRows();
      expect(openRows()).toHaveLength(1);
      expect(only.id).not.toBe(first.id);
      expect(only.intro?.kind).toBe(to);
      expect(
        useLandingDraftStore.getState().drafts.find((d) => d.id === first.id),
      ).toMatchObject({ closed: true, content: TYPED, intro: { kind: from } });
    },
  );

  it.each([
    { from: "task", to: "factory" },
    { from: "factory", to: "task" },
  ] as const)(
    "a $to opened over an empty $from leaves one open draft marked $to and no $from draft",
    ({ from, to }) => {
      openNew(from);

      openNew(to);

      const [only] = openRows();
      expect(openRows()).toHaveLength(1);
      expect(only.intro?.kind).toBe(to);
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    },
  );
});
