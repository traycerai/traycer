import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRouter,
} from "@tanstack/react-router";
import type { ISystemBackHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { routeTree } from "@/routeTree.gen";
import type { AppRouter } from "@/router";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSystemBack } from "@/components/layout/shell/use-system-back";
import {
  __resetTabNavigationControllerForTesting,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { setMobileApp } from "@/lib/mobile-app";
import {
  rememberNotificationDraft,
  usePhoneNotificationDraft,
} from "@/stores/home/phone-notification-draft";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { useAuthStore } from "@/stores/auth/auth-store";

const TASK_ID = "task-opened-from-notification";
const TASK_TAB_ID = "notification-task-tab";
const VIEWER_ID = "phone-viewer";

class FakeSystemBack implements ISystemBackHost {
  private readonly handlers = new Set<() => void>();
  readonly minimize = vi.fn(async (): Promise<void> => {});

  onBack(handler: () => void): { dispose: () => void } {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }

  press(): void {
    for (const handler of this.handlers) handler();
  }
}

function makeRouter(): AppRouter {
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: {
      queryClient: new QueryClient(),
      getAuthSnapshot: () => useAuthStore.getState(),
      getHostClient: () => null,
    },
  });
}

function mountPhoneBack(router: AppRouter, systemBack: FakeSystemBack): void {
  const queryClient = new QueryClient();
  renderHook(() => useSystemBack(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
          <RouterContextProvider router={router}>
            {children}
          </RouterContextProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
}

function openPhoneDraft(): string {
  const landingDrafts = useLandingDraftStore.getState();
  const draftId = landingDrafts.createDraft(null);
  landingDrafts.setDraftContent(
    draftId,
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Keep my Default draft" }],
        },
      ],
    },
    null,
  );
  const ref: TabRef = { kind: "draft", id: draftId };
  useTabsStore.getState().ensurePresent(ref);
  useTabsStore.getState().focusRef(ref);
  return draftId;
}

describe("phone notification Back to a home draft", () => {
  afterEach(() => {
    cleanup();
    __resetTabNavigationControllerForTesting();
    setMobileApp(false);
    usePhoneNotificationDraft.setState({ target: null });
    useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
    useTabsStore.setState(useTabsStore.getInitialState());
    useAuthStore.getState().setSignedOut();
  });

  it("reopens the same Default draft after a notification opens another task", async () => {
    __resetTabNavigationControllerForTesting();
    setMobileApp(true);
    useAuthStore.getState().setSignedIn(
      {
        userId: VIEWER_ID,
        userName: "Phone viewer",
        email: "phone-viewer@example.com",
      },
      { userId: VIEWER_ID, username: "phone-viewer" },
      [],
    );
    const draftId = openPhoneDraft();
    const router = makeRouter();
    const systemBack = new FakeSystemBack();
    mountPhoneBack(router, systemBack);

    rememberNotificationDraft(TASK_ID);
    router.history.push(`/epics/${TASK_ID}/${TASK_TAB_ID}`);
    tabNavigationController.setLocationReader(() => ({
      pathname: router.history.location.pathname,
      state: router.history.location.state,
      search: undefined,
    }));
    act(() => systemBack.press());

    await waitFor(() => {
      expect(router.history.location.pathname).toBe(`/draft/${draftId}`);
    });
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
        ?.content,
    ).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Keep my Default draft" }],
        },
      ],
    });
    expect(systemBack.minimize).not.toHaveBeenCalled();
  });
});
