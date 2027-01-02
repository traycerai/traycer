import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  listenForTaskRetry,
  beginTaskCheck,
  confirmTaskLoss,
  useScopedTaskLoss,
} from "@/stores/epics/scoped-task-loss";
import { useDeniedTaskLink } from "@/stores/notifications/denied-task-link";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { setMobileApp } from "@/lib/mobile-app";
import type { NotificationNavigate } from "@/lib/notifications";
import { useNotificationActivationWithNavigate } from "@/hooks/notifications/use-notification-activation";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { usePhoneNotificationDraft } from "@/stores/home/phone-notification-draft";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";

const activationBinding = vi.hoisted(() => ({ value: null as object | null }));

vi.mock("@/lib/host", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/host")>()),
  useHostBinding: () => activationBinding.value,
}));

const TASK_ID = "550e8400-e29b-41d4-a716-446655440000";

let signIn: RealSignInBinding | null = null;
let client: HostClient<HostRpcRegistry> | null = null;
let queryClient: QueryClient | null = null;
let messenger: MockHostMessenger<HostRpcRegistry> | null = null;
const steps: string[] = [];
const navigation: unknown[] = [];

function wrapper(): (props: { readonly children: ReactNode }) => ReactNode {
  const currentQueryClient = queryClient;
  if (!currentQueryClient) throw new Error("Expected the phone query client");
  return ({ children }) => (
    <QueryClientProvider client={currentQueryClient}>
      {children}
    </QueryClientProvider>
  );
}

const navigate: NotificationNavigate = (options) => {
  steps.push("navigate");
  navigation.push(options);
  return Promise.resolve();
};

afterEach(() => {
  cleanup();
  setMobileApp(false);
  activationBinding.value = null;
  usePhoneNotificationDraft.setState({ target: null });
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState());
  useAuthStore.getState().setSignedOut();
  useSelectionAuthorityStore.getState().reset();
  queryClient?.clear();
  queryClient = null;
  signIn?.dispose();
  signIn = null;
  client = null;
  messenger = null;
  steps.length = 0;
  navigation.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  __resetTabNavigationControllerForTesting();
  useDeniedTaskLink.setState({ link: null });
});

describe("phone notification activation", () => {
  it.each([
    "allowed",
    "denied",
    "reinstated",
    "reinstated while open",
    "still denied",
    "newer denial",
  ])(
    "checks the current grant before routing a notification (%s)",
    async (access) => {
      signIn = await createRealSignInBinding();
      queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      __resetTabNavigationControllerForTesting();
      setMobileApp(true);
      const currentSignIn = signIn;
      const currentQueryClient = queryClient;

      const previouslyDenied = access !== "allowed" && access !== "denied";
      const deny = () =>
        confirmTaskLoss(beginTaskCheck("user-a", TASK_ID), ["my unsent text"]);
      if (previouslyDenied) {
        const canvas = useEpicCanvasStore.getState();
        const tabId = canvas.openEpicTab(TASK_ID, "Task");
        expect(deny()).toBe(true);
        if (access !== "reinstated while open") {
          canvas.closeTab(tabId);
          expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
            tabId,
          );
        }
      }
      const refused = access === "denied" || access === "still denied";
      let requestId = 0;
      messenger = new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `phone-task-access-${++requestId}`,
        handlers: {
          "epic.listTaskHosts": () => {
            steps.push("task-access");
            if (access === "newer denial") deny();
            if (refused)
              throw new HostRpcError({
                code: "FORBIDDEN",
                message: "Forbidden",
                requestId: "task-link",
                method: "epic.listTaskHosts",
                fatalDetails: null,
              });
            return { hosts: [] };
          },
        },
      });
      client = new HostClient<HostRpcRegistry>({
        registry: hostRpcRegistry,
        invalidator: createHostQueryInvalidator(currentQueryClient),
        messenger,
        findHostById: () => mockLocalHostEntry,
      });
      client.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "phone-notification-token",
        }),
      );
      activationBinding.value = {
        ...currentSignIn.binding,
        hostClient: client,
      };
      const { hostId } = mockLocalHostEntry;
      mountTestSelectionAuthority({
        hosts: [{ hostId, kind: "local", teamOwned: false, route: "direct" }],
        localHostId: hostId,
        readyComputers: [hostId],
      });
      const draftId = useLandingDraftStore.getState().createDraft(null);
      const draftRef: TabRef = { kind: "draft", id: draftId };
      useTabsStore.getState().ensurePresent(draftRef);
      useTabsStore.getState().focusRef(draftRef);

      const originalRevalidate =
        currentSignIn.auth.revalidateCurrentContextAfterInvalidation.bind(
          currentSignIn.auth,
        );
      vi.spyOn(
        currentSignIn.auth,
        "revalidateCurrentContextAfterInvalidation",
      ).mockImplementation(async () => {
        steps.push("auth");
        return originalRevalidate();
      });
      const hook = renderHook(
        () => useNotificationActivationWithNavigate(navigate),
        { wrapper: wrapper() },
      );

      const retry = vi.fn();
      const stop = listenForTaskRetry(retry);
      const completion = new Promise<string>((resolve) => {
        hook.result.current.activate({
          payload: { kind: "epic", epicId: TASK_ID },
          receivedAt: 4_000,
          feedId: null,
          originHostId: null,
          onResult: resolve,
        });
      });

      let outcome = "";
      await act(async () => {
        outcome = await completion;
      });
      stop();
      if (refused || access === "newer denial") {
        expect(steps).toEqual(["auth", "task-access"]);
        if (previouslyDenied)
          expect(
            useScopedTaskLoss.getState().entries.get(TASK_ID),
          ).toMatchObject({ status: "denied", drafts: ["my unsent text"] });
        expect(outcome).toBe("failure");
        expect(navigation).toEqual([]);
        expect(usePhoneNotificationDraft.getState().target).toBeNull();
        expect(useDeniedTaskLink.getState().link).toMatchObject({
          taskId: TASK_ID,
          userId: "user-a",
        });
        return;
      }
      expect(outcome).toBe("success");
      if (access === "reinstated while open") {
        expect(retry).toHaveBeenCalledWith(
          expect.objectContaining({ taskId: TASK_ID, confirmed: true }),
        );
      } else
        expect(useScopedTaskLoss.getState().entries.has(TASK_ID)).toBe(false);

      expect(steps).toEqual(["auth", "task-access", "navigate"]);
      expect(messenger.calls.map((call) => call.method)).toEqual([
        "epic.listTaskHosts",
      ]);
      expect(navigation[0]).toMatchObject({
        to: "/task/$epicId/$tabId",
        params: { epicId: TASK_ID },
      });
      expect(usePhoneNotificationDraft.getState().target).toMatchObject({
        taskId: TASK_ID,
        draftId,
        userId: "user-a",
      });
    },
  );
});
