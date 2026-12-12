/**
 * Quit asks every window for a fresh, fenced answer, and a window that never
 * answers leaves Quit showing the one system box. Sign-in and the onboarding
 * tour render without `AppShell`, so the bridge that answers has to sit above
 * the split between the shells.
 *
 * These cases render the real `RootSurface` and the real bridge over the real
 * registry; only the shells' bodies and the preload's `appLifecycle` are faked.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { RootSurface } from "@/routes/root-route-components";
import { releaseUnsyncedExitFence } from "@/lib/windows/unsynced-exit-fence";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Outlet: () => <div data-testid="outlet" />,
}));
vi.mock("@/components/layout/app-shell", () => ({
  AppShell: (props: { readonly children: ReactNode }) => (
    <div data-testid="app-shell">{props.children}</div>
  ),
}));
vi.mock("@/components/layout/tabs/tab-detach-owner", () => ({
  TabDetachOwner: () => null,
}));
vi.mock("@/components/layout/header/use-desktop-menu-bar-active", () => ({
  useDesktopMenuBarActive: () => false,
}));
vi.mock("@/components/onboarding/onboarding-page", () => ({
  OnboardingPage: () => <div data-testid="onboarding" />,
}));
vi.mock("@/components/auth/auth-landing-page", () => ({
  AuthLandingPage: () => <div data-testid="auth-landing" />,
}));

type Handler = (payload: unknown) => void;

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

/** The preload's `appLifecycle`, faked at its edge. */
function installEdge() {
  const handlers: { fresh: Handler | null } = { fresh: null };
  const replies = new Map<string, (answer: unknown) => void>();
  const advertised: unknown[] = [];
  Reflect.set(window, "runnerHost", {
    appLifecycle: {
      setUnsyncedEditsSnapshot: vi.fn((snapshot: unknown) => {
        advertised.push(snapshot);
        return Promise.resolve();
      }),
      acknowledgeQuitRequest: vi.fn(() => Promise.resolve()),
      respondToQuitRequest: vi.fn(() => Promise.resolve()),
      onQuitRequested: () => ({ dispose: () => undefined }),
      onQuitRequestWithdrawn: () => ({ dispose: () => undefined }),
      onReleaseUnsyncedExitFence: () => ({ dispose: () => undefined }),
      onGetFreshUnsyncedSnapshot: (handler: Handler) => {
        handlers.fresh = handler;
        return { dispose: () => undefined };
      },
      respondFreshUnsyncedSnapshot: vi.fn((answer: { requestId: string }) => {
        replies.get(answer.requestId)?.(answer);
        replies.delete(answer.requestId);
        return Promise.resolve();
      }),
    },
  });
  return {
    advertised,
    /** Main's read for the final check of a Quit. */
    sealedRead: (requestId: string, fenceId: string) => {
      const reply = Promise.withResolvers<unknown>();
      replies.set(requestId, reply.resolve);
      act(() => {
        handlers.fresh?.({
          requestId,
          fenceId,
          reviewOnly: true,
          requireHostAck: true,
        });
      });
      return reply.promise;
    },
  };
}

function openDirtyEpic(epicId: string): void {
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  handle.doc.getMap("epic").set("title", "Words");
  handle.store.setState({ isDirty: true, unsyncedQueueSize: 2 });
  __getOpenEpicRegistryForTests().acquireMounted(epicId, () => handle);
}

function surface(isStandalone: boolean) {
  return (
    <RootSurface
      showOnboarding={false}
      isStandalone={isStandalone}
      admissionRefusal={null}
    />
  );
}

describe("the quit bridge in the standalone shell", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  afterEach(() => {
    for (const id of ["fence-1", "fence-2"]) releaseUnsyncedExitFence(id);
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  it("answers a signed-out window's fenced read with an empty answer that holds the fence", async () => {
    const edge = installEdge();
    const view = render(surface(true));

    expect(view.queryByTestId("app-shell")).toBeNull();
    // Advertised as ready, so main asks it instead of treating it as unchecked.
    expect(edge.advertised).toEqual([[]]);
    expect(await edge.sealedRead("seal-1", "fence-1")).toMatchObject({
      requestId: "seal-1",
      supportsExitFence: true,
      heldFenceId: "fence-1",
      snapshot: [],
    });
  });

  it("reports the words a mixed window still holds, rather than answering empty for its route", async () => {
    const edge = installEdge();
    openDirtyEpic("epic-words");
    render(surface(true));

    const answer = await edge.sealedRead("seal-1", "fence-1");

    expect(answer).toMatchObject({ heldFenceId: "fence-1" });
    expect(Reflect.get(answer as object, "snapshot")).toEqual([
      expect.objectContaining({ epicId: "epic-words", isDirty: true }),
    ]);
  });

  it("keeps the fence it holds when the window moves between the shells", async () => {
    const edge = installEdge();
    const view = render(surface(true));
    await edge.sealedRead("seal-1", "fence-1");

    // Sign-in completes: the window moves to the app shell, and words are
    // typed under the fence the standalone shell took.
    view.rerender(surface(false));
    openDirtyEpic("epic-words");

    expect(view.queryByTestId("app-shell")).not.toBeNull();
    const answer = await edge.sealedRead("seal-2", "fence-1");
    // The same bridge answers with the work it sealed: a new one would read
    // the registry afresh and find the words.
    expect(answer).toMatchObject({ heldFenceId: "fence-1", snapshot: [] });
  });
});
