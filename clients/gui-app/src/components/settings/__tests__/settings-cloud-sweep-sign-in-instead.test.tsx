import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { RoutingCard } from "@/components/chat/fallback/routing-card";
import {
  FAILED_CLAUDE_TUPLE,
  TARGET_CODEX_TUPLE,
  pendingFallback,
} from "@/components/chat/fallback/__tests__/fallback-fixtures";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostOptionsFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  answerHostList,
  registerSweepHarness,
  renderSection,
  settle,
  sweepTree,
} from "./settings-cloud-sweep-support";

const mocks = vi.hoisted(() => ({ openSettings: vi.fn() }));

// The host's answer to the cancel the card sends first: applied.
vi.mock("@/hooks/host/use-host-scoped-mutation", () => ({
  useHostScopedMutationForClient: (
    _client: unknown,
    options: {
      readonly onSuccess:
        | ((data: { readonly outcome: string }, variables: unknown) => void)
        | undefined;
    },
  ) => ({
    mutate: (variables: unknown) => {
      options.onSuccess?.({ outcome: "applied" }, variables);
    },
    isPending: false,
  }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: mocks.openSettings }),
}));
// The account host lists fail, and the account has no computer to show instead.
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({ hosts: [], activeHostId: null, listsFailed: true }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

registerSweepHarness("phone");
afterEach(() => {
  cleanup();
  const focus = useProvidersFocusStore.getState();
  focus.clearFocusHarnessId();
  focus.clearFocusHostId();
  focus.clearFocusTab();
});

describe("Sign in instead from a chat Traycer cloud serves", () => {
  it("opens Providers on the host lists' failure notice, not the deep-link spinner", async () => {
    answerHostList(() => {
      throw new Error("Personal computer inventory unavailable");
    });
    const pending = pendingFallback({
      state: "hold",
      reason: "auth",
      failedTuple: FAILED_CLAUDE_TUPLE,
      targetTuple: TARGET_CODEX_TUPLE,
      impendingAction: null,
      deadline: Date.now() + 12_000,
      attempt: 1,
      maxAttempts: 3,
      queuedItemsMoving: 0,
      siblingSwitching: 0,
      traversalId: "traversal-cloud",
      revision: 1,
    });
    render(
      sweepTree(
        createElement(TabHostContext.Provider, {
          value: POOL_HOST_ID,
          children: createElement(TooltipProvider, {
            children: createElement(RoutingCard, {
              state: { kind: "countdown", pending },
              client: null,
              chatId: "chat-cloud",
              epicId: "epic-cloud",
              hostId: POOL_HOST_ID,
              canAct: true,
            }),
          }),
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in instead" }));
    expect(mocks.openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "providers" }),
    );
    cleanup();

    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: PERSONAL_PICK,
      defaultHostId: null,
    });
    await renderSection("providers");
    await settle();

    expect(screen.queryByTestId("providers-deep-link-pending")).toBeNull();
    expect(screen.getByTestId("host-scope-lists-failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });
});
