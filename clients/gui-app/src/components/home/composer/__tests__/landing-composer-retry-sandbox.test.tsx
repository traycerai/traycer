import {
  host,
  TRAYCER_PICK,
  NEW_STAGE,
  SURFACE,
  TYPED,
  HOST_ID,
  signInUserA,
  mount,
  toolbar,
  composer,
} from "./landing-composer-stage-fixture";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  sendingAttempt,
  sendingBeginInput,
} from "@/stores/home/__tests__/sending-draft-fixture";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  userWith,
  userSubscription,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
function balance(credits: number) {
  return userWith(
    userSubscription({
      totalPlanCredits: credits,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: credits,
    }),
    [],
  );
}
async function failedDraft() {
  signInUserA();
  const { profile } = useAuthStore.getState();
  useAuthStore.setState({
    profile: {
      userId: "user-a",
      userName: "user-a",
      email: "user-a@example.test",
    },
  });
  onTestFinished(() => useAuthStore.setState({ profile }));
  host.member = balance(100);
  host.offersShapes = true;
  host.placementHostId = HOST_ID;
  host.harnesses = { harnesses: [{ id: "traycer", available: true }] };
  host.cloudModels = ["traycer-saved"];
  host.traycerHostModels = [{ slug: "traycer-saved", label: "Traycer A" }];
  const drafts = useLandingDraftStore.getState();
  const id = drafts.createDraft(TRAYCER_PICK);
  drafts.setDraftContent(id, TYPED, { from: 1, to: 1 });
  const view = mount(id, TRAYCER_PICK);
  const task = draftRuntimeRegistry.getOrHydrate(id)?.pendingTask;
  if (!task) throw new Error("Missing draft");
  act(() => {
    host.installEditor?.();
    host.snapshot?.();
    const attempt = sendingAttempt(id, TYPED);
    expect(
      task.begin({
        ...sendingBeginInput(TYPED),
        hostId: HOST_ID,
        userId: "user-a",
        saveHandoff: () => true,
      }),
    ).toBe(true);
    task.attach(attempt, HOST_ID);
    task.filesStopped(attempt, "Missing file");
    task.finish(attempt);
  });
  expect(screen.getByText("Missing file")).toBeTruthy();
  act(() => {
    useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    useStagedSandboxStore
      .getState()
      .report(SURFACE, { phase: "creating", ownerId: id, sendTaken: false });
  });
  await waitFor(() =>
    expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
  );
  return { id, view };
}

it.for(["short", "launch", "pending"] as const)(
  "replaces the old failure on a new sandbox Retry (%s)",
  async (outcome) => {
    host.placementAdmits = outcome === "pending";
    const { id, view } = await failedDraft();
    const read = Promise.withResolvers<{
      data: AuthenticatedUser;
      isError: boolean;
    }>();
    host.readBalance.mockReturnValueOnce(read.promise);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(host.readBalance).toHaveBeenCalledTimes(1);
    await act(async () => {
      const data = balance(outcome === "launch" ? 100 : 0);
      host.member = data;
      view.rerender(composer(id, TRAYCER_PICK));
      if (outcome === "pending") {
        const record = pendingSend({
          userId: "user-a",
          content: TYPED,
          landingSource: {
            draftId: id,
            windowId: "here",
            ownershipEpoch: null,
            clearRevision: 0,
          },
        });
        usePendingSandboxSendStore.setState({ sends: { [record.id]: record } });
      }
      read.resolve({ data, isError: false });
      await read.promise;
    });
    if (outcome === "pending") {
      expect(
        screen.getByText(/Checking whether your message was sent/),
      ).toBeTruthy();
      await act(() => usePendingSandboxSendStore.setState({ sends: {} }));
      expect(
        screen.queryByText(/Checking whether your message was sent/),
      ).toBeNull();
    }
    if (outcome !== "launch")
      expect(readStagedSandbox(SURFACE)?.sendTaken).toBe(false);
    if (outcome === "launch") {
      expect(readStagedSandbox(SURFACE)?.sendTaken).toBe(true);
      expect(screen.getByTestId("opening-chat")).toBeTruthy();
    }
    expect(screen.queryByText("Missing file")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    if (outcome === "short")
      expect(screen.getByTestId("composer-host-notice").textContent).toMatch(
        /credit/i,
      );
    expect(host.startTask).not.toHaveBeenCalled();
    expect(host.submittedHost).not.toHaveBeenCalled();
  },
);
