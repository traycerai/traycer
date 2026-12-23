/**
 * Sign-in and the onboarding tour render without `AppShell`, so `QuitInterceptBridge`
 * sits above the split between shells and advertises readiness + replies to fresh
 * snapshot queries across standalone and app shells.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { RootSurface } from "@/routes/root-route-components";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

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
    reviewRead: (requestId: string) => {
      const reply = Promise.withResolvers<unknown>();
      replies.set(requestId, reply.resolve);
      act(() => {
        handlers.fresh?.({
          requestId,
          reviewOnly: true,
        });
      });
      return reply.promise;
    },
  };
}

function openDirtyEpic(epicId: string): void {
  const driver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId,
        title: "Words",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: driver.factories,
    writeCommand: null,
  });
  driver.serve(laneTask({ title: "Words" }));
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
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  it("advertises readiness and answers a signed-out window's review read with an empty snapshot", async () => {
    const edge = installEdge();
    const view = render(surface(true));

    expect(view.queryByTestId("app-shell")).toBeNull();
    expect(edge.advertised).toEqual([[]]);
    expect(await edge.reviewRead("review-1")).toEqual({
      requestId: "review-1",
      snapshot: [],
    });
  });

  it("reports the words a mixed window still holds, rather than answering empty for its route", async () => {
    const edge = installEdge();
    openDirtyEpic("epic-words");
    render(surface(true));

    const answer = await edge.reviewRead("review-1");

    expect(Reflect.get(answer as object, "snapshot")).toEqual([
      expect.objectContaining({ epicId: "epic-words", isDirty: true }),
    ]);
  });

  it("keeps answering fresh reads from the live registry after moving between shells", async () => {
    const edge = installEdge();
    const view = render(surface(true));
    expect(await edge.reviewRead("review-1")).toEqual({
      requestId: "review-1",
      snapshot: [],
    });

    view.rerender(surface(false));
    openDirtyEpic("epic-words");

    expect(view.queryByTestId("app-shell")).not.toBeNull();
    const answer = await edge.reviewRead("review-2");
    expect(answer).toEqual({
      requestId: "review-2",
      snapshot: [
        expect.objectContaining({ epicId: "epic-words", isDirty: true }),
      ],
    });
  });
});
