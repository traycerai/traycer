/**
 * A desktop Send to a team's sandbox that the team refuses: main gives the
 * message back to a draft before the landing ends, so nothing later confirms
 * it and wakes the sandbox for it. The handoff's answers are main's.
 */
import {
  deferred,
  landingMocks,
  queryClientWrapper,
  setupLandingComposerActions,
  SUBMITTED_PROMPT,
  useTestPlacementTarget,
} from "./use-landing-composer-actions.fixture";
import {
  createLandingAttachmentFixture,
  landingTeamEnvironment,
} from "./landing-attachment-fixture";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import type { DesktopLandingHandoff } from "@/components/home/hooks/desktop-landing-handoff";
import {
  useLandingComposerActions,
  type LandingStagedSandboxResult,
} from "@/components/home/hooks/use-landing-composer-actions";
import {
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
} from "@/lib/persist/undelivered-sends-port";
import { STAGED_ATTACH_FAILED_COPY } from "@/hooks/epic/use-epic-attach-environment-mutation";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { TEAM_PLAN_REQUIRED_MESSAGE } from "@traycer-clients/shared/host-client/task-environment-attachment";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const SOURCE_DRAFT_ID = "draft-source";
const RETURNED_DRAFT_ID = "draft-returned";

function teamPlanRequiredRefusal(): HostRpcError {
  return new HostRpcError({
    code: "FORBIDDEN",
    message: TEAM_PLAN_REQUIRED_MESSAGE,
    requestId: "request-attach-plan-required",
    method: "epic.attachEnvironment",
    fatalDetails: null,
  });
}

/** The handoff a pressed desktop Send holds. */
function desktopHandoff(returnedDraftId: string | null) {
  let state: "pre" | "consumed" = "pre";
  return {
    draftId: SOURCE_DRAFT_ID,
    current: () => true,
    consume: () => {
      state = "consumed";
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      return "consumed" as const;
    },
    consumptionState: () => state,
    postConsumeCurrent: () => true,
    removeSource: () => Promise.resolve("removed" as const),
    issueCurrent: () => true,
    unwindBeforeConsume: () => true,
    recoverUnissued: vi.fn(() => Promise.resolve(returnedDraftId)),
    markCreateIssued: () => undefined,
    confirmAccepted: vi.fn(() => Promise.resolve(true)),
    finishConfirmation: vi.fn(),
  } satisfies DesktopLandingHandoff;
}

/** Shows a draft's tab beside the ones already open. */
function showDraftTab(draftId: string): void {
  useLandingDraftStore.getState().createDraftWithId(draftId, null);
  const ref = { kind: "draft" as const, id: draftId };
  useTabsStore.setState((state) => ({
    items: [...state.items, { kind: "tab", id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    stripOrder: [...state.stripOrder, ref],
  }));
}

/** Main's new Start-page draft reaches this window. */
function deliverReturnedDraft(): void {
  act(() => {
    useLandingDraftStore.getState().createDraftWithId(RETURNED_DRAFT_ID, null);
  });
}

function shownItemId(): string | null {
  return useTabsStore.getState().activeItemId;
}

/** Presses Send for a task on a team's sandbox; its attachment waits for `refuse`. */
async function sendToTeamSandbox(
  signal: AbortSignal,
  desktop: DesktopLandingHandoff,
) {
  const attachment = await createLandingAttachmentFixture({
    userId: "user-landing",
    token: "landing-token",
    hostId: landingMocks.getActiveHostId(),
    teamEnvironments: [landingTeamEnvironment("team-9")],
  });
  onTestFinished(() => attachment.dispose());
  landingMocks.writePressBinding = { auth: attachment.auth };
  await openBoundLandingWindow(signal, {
    accountId: "user-landing",
    windowId: "default",
    directory: null,
    bindSends: true,
  });
  installDesktopUndeliveredSends({
    call: () => ({ kind: "unavailable", reason: "not read here" }),
    onChange: () => ({ dispose: () => undefined }),
  });
  onTestFinished(() => resetUndeliveredSendsForTests());
  showDraftTab(SOURCE_DRAFT_ID);

  const attach = deferred<unknown>();
  const attachAsked = deferred<void>();
  landingMocks.request.mockImplementation((method) => {
    if (method !== "epic.attachEnvironment")
      return Promise.resolve({ roomInfo: null });
    attachAsked.resolve();
    return attach.promise;
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  onTestFinished(() => queryClient.clear());
  const wrapper = queryClientWrapper(queryClient);
  const target = renderHook(() => useTestPlacementTarget(), { wrapper }).result
    .current;
  const { result } = renderHook(() => useLandingComposerActions(target), {
    wrapper,
  });
  const current = (): boolean => true;
  const pressed: { result: LandingStagedSandboxResult } = { result: null };
  act(() => {
    pressed.result = result.current.startTaskOnStagedSandbox({
      stagedDesktop: true,
      stagedCurrent: current,
      stagedIssueCurrent: current,
      stagedConsumeCurrent: current,
      stagedRecoveryCurrent: current,
      onTransferStopped: () => undefined,
      draftId: SOURCE_DRAFT_ID,
      owner: null,
      sandboxTeamId: "team-9",
      text: SUBMITTED_PROMPT,
      hand: () => ({
        sendId: "send-1",
        desktop,
        isCurrent: current,
        confirm: () => undefined,
        giveBack: () => null,
      }),
    });
  });
  await attachAsked.promise;
  const settle = (error: HostRpcError): Promise<void> =>
    act(async () => {
      attach.reject(error);
      await pressed.result;
    });
  return {
    refuse: () => settle(teamPlanRequiredRefusal()),
    /** The attachment ends without an answer from the team. */
    leaveUnanswered: () =>
      settle(hostClientUnavailableError("epic.attachEnvironment")),
  };
}

describe("a desktop Send its team refuses", () => {
  setupLandingComposerActions();
  beforeEach(() => {
    vi.mocked(toast).mockClear();
  });

  it("opens the message's draft again with the reason, and never confirms it for the sandbox", async ({
    signal,
  }) => {
    const desktop = desktopHandoff(RETURNED_DRAFT_ID);
    const { refuse } = await sendToTeamSandbox(signal, desktop);
    await refuse();

    expect(desktop.recoverUnissued).toHaveBeenCalledTimes(1);
    expect(desktop.confirmAccepted).not.toHaveBeenCalled();
    expect(desktop.finishConfirmation).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.error).mock.calls.map(([line]) => line)).toEqual([
      STAGED_ATTACH_FAILED_COPY,
    ]);

    landingMocks.navigate.mockClear();
    deliverReturnedDraft();
    expect(landingMocks.navigate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ params: { draftId: RETURNED_DRAFT_ID } }),
    );
    expect(toast).not.toHaveBeenCalled();
  });

  it("leaves the tab the person moved to, and says where the message is", async ({
    signal,
  }) => {
    const { refuse } = await sendToTeamSandbox(
      signal,
      desktopHandoff(RETURNED_DRAFT_ID),
    );
    act(() => showDraftTab("draft-typing"));
    await refuse();
    landingMocks.navigate.mockClear();
    deliverReturnedDraft();

    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(shownItemId()).toBe(
      tabItemId({ kind: "draft", id: "draft-typing" }),
    );
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      "Your message wasn't sent. It's saved in your drafts.",
      expect.anything(),
    );
    expect(vi.mocked(toast).mock.calls[0]?.[1]?.action).toMatchObject({
      label: "Open draft",
    });
    expect(vi.mocked(toast.error).mock.calls.map(([line]) => line)).toEqual([
      STAGED_ATTACH_FAILED_COPY,
    ]);
  });

  it("says where the message is when the person moves on before its draft arrives", async ({
    signal,
  }) => {
    const { refuse } = await sendToTeamSandbox(
      signal,
      desktopHandoff(RETURNED_DRAFT_ID),
    );
    await refuse();
    expect(toast).not.toHaveBeenCalled();
    act(() => showDraftTab("draft-typing"));
    landingMocks.navigate.mockClear();
    deliverReturnedDraft();

    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      "Your message wasn't sent. It's saved in your drafts.",
      expect.anything(),
    );
  });

  it("says only that the message wasn't sent while main can't give it back yet", async ({
    signal,
  }) => {
    const { refuse } = await sendToTeamSandbox(signal, desktopHandoff(null));
    landingMocks.navigate.mockClear();
    await refuse();

    expect(vi.mocked(toast.error).mock.calls.map(([line]) => line)).toEqual([
      "Couldn't send your message.",
    ]);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("leaves a message whose attachment got no answer to its driver, unconfirmed", async ({
    signal,
  }) => {
    const desktop = desktopHandoff(RETURNED_DRAFT_ID);
    const { leaveUnanswered } = await sendToTeamSandbox(signal, desktop);
    await leaveUnanswered();

    expect(desktop.recoverUnissued).not.toHaveBeenCalled();
    expect(desktop.confirmAccepted).not.toHaveBeenCalled();
    expect(desktop.finishConfirmation).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
