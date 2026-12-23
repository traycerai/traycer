import "@/lib/persist/__tests__/undelivered-sends-desktop-window";
import {
  createdEpicIdFromRequests,
  defaultToolbar,
  deferred,
  editorHandleForPrompt,
  jsonContentForPrompt,
  landingMocks,
  queryClientWrapper,
  setupLandingComposerActions,
  SUBMITTED_PROMPT,
  TEST_HOST_ID,
  useTestPlacementTarget,
} from "./use-landing-composer-actions.fixture";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { tabItemId } from "@/stores/tabs/layout";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";

describe("Retry of a lost create in a desktop window", () => {
  setupLandingComposerActions();

  it("opens the confirmed task in its draft's tab while main publishes the delivery", async ({
    signal,
  }) => {
    landingMocks.imagePartition = "w1";
    const accountId = "user-landing";
    const bound = await openBoundLandingWindow(signal, {
      accountId,
      windowId: "w1",
      directory: null,
      bindSends: true,
    });
    await Promise.all([
      useInitialChatHandoffStore.persist.rehydrate(),
      useWorktreeIntentStagingStore.persist.rehydrate(),
    ]);
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    tabCommandCoordinator.installSourceReconciliation();
    bound.beforeClose(
      startHeldLandingSends({
        clientFor: () => null,
        deleteClientFor: () => null,
      }),
    );

    const draftId = "draft-retry";
    const content = jsonContentForPrompt(SUBMITTED_PROMPT);
    useLandingDraftStore.getState().createDraftWithId(draftId, null);
    useLandingDraftStore.getState().setDraftContent(draftId, content, null);
    const draftTab = { kind: "draft" as const, id: draftId };
    const otherTab = {
      kind: "epic" as const,
      id: useEpicCanvasStore
        .getState()
        .openEpicTabInBackground("epic-other", "Other task"),
    };
    useTabsStore.setState({
      items: [draftTab, otherTab].map((ref) => ({
        kind: "tab",
        id: tabItemId(ref),
        ref,
      })),
      activeItemId: tabItemId(draftTab),
      stripOrder: [draftTab, otherTab],
    });
    await flushLandingDraftProjection();

    let creates = 0;
    landingMocks.request.mockImplementation((method) => {
      if (method !== "epic.create") return Promise.resolve({});
      creates += 1;
      if (creates === 1)
        return Promise.reject(
          new HostRpcError({
            code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
            message: "The outcome is unknown.",
            requestId: "lost-answer",
            method: "epic.create",
            fatalDetails: null,
          }),
        );
      return Promise.resolve({
        roomInfo: null,
        task: { epic: { light: { id: createdEpicIdFromRequests() } } },
        initialTurnStarted: false,
      });
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    onTestFinished(() => queryClient.clear());
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null) throw new Error("expected the draft's runtime");
    const settled = deferred<boolean>();
    act(() => {
      result.current.beginTask({
        runtime,
        content,
        hostId: TEST_HOST_ID,
        toolbar: defaultToolbar(),
        slashCatalog: null,
      });
    });
    act(() => {
      result.current.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: settled.resolve,
        toolbar: defaultToolbar(),
      });
    });
    await act(() => untilAborted(settled.promise, signal));
    const epicId = createdEpicIdFromRequests();
    const row = selectInitialChatHandoff(
      useInitialChatHandoffStore.getState(),
      { hostId: TEST_HOST_ID, userId: accountId, epicId },
    );
    if (row === null) throw new Error("expected the saved opening");
    // Without the captured row, main publishes no delivery at Retry.
    expect(row.opening?.confirmedSource).toBeDefined();

    await act(() => result.current.retryOpening(row));

    expect(creates).toBe(2);
    expect(bound.desktop.store.retiredState(draftId)).toBe("retired");
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    const shown = selectHostFocusedRef(useTabsStore.getState());
    expect(
      shown === null
        ? null
        : useEpicCanvasStore.getState().tabsById[shown.id]?.epicId,
    ).toBe(epicId);
    expect(useTabsStore.getState().stripOrder).toEqual([shown, otherTab]);
    expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
  });
});
