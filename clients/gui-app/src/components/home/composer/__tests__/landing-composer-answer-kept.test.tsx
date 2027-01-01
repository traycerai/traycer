import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { toast, type ExternalToast } from "sonner";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  host,
  signInUserA,
  HOST_ID,
  TRAYCER_PICK,
  NEW_STAGE,
  SURFACE,
  TYPED,
  mount,
  draftById,
  toolbar,
} from "./landing-composer-stage-fixture";

it.for([
  { step: "staged", lines: 0, toasts: 1 },
  { step: "creating", lines: 0, toasts: 1 },
  { step: "closed", lines: 0, toasts: 0 },
  { step: "reopened", lines: 0, toasts: 0 },
  { step: "another draft", lines: 0, toasts: 1 },
  { step: "new refusal", lines: 1, toasts: 0 },
  { step: "delivered", lines: 0, toasts: 0 },
] as const)(
  "answers a late Send only for the open draft's latest press ($step)",
  async ({ step, lines, toasts }) => {
    signInUserA();
    host.harnesses = { harnesses: [{ id: "traycer", available: true }] };
    host.cloudModels = ["traycer-saved"];
    host.traycerHostModels = [{ slug: "traycer-saved", label: "Traycer A" }];
    const drafts = useLandingDraftStore.getState();
    const id = drafts.createDraft(TRAYCER_PICK);
    drafts.setDraftContent(id, TYPED, { from: 1, to: 1 });
    const view = mount(id, TRAYCER_PICK);
    const stages = useStagedSandboxStore.getState();
    act(() => {
      stages.stage(SURFACE, NEW_STAGE);
      stages.report(SURFACE, {
        ownerId: id,
        phase: step === "creating" ? "creating" : "staged",
        draftStart: true,
        clientRequestId: "first",
      });
      host.installEditor?.();
      host.snapshot?.();
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    const error = vi.spyOn(toast, "error").mockReturnValue("notice");
    onTestFinished(() => error.mockRestore());
    const balance = Promise.withResolvers<{ data: null; isError: boolean }>();
    host.readBalance.mockReturnValueOnce(balance.promise);
    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
    expect(host.readBalance).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    view.unmount();
    const reason = "Update Traycer on the other computer.";
    if (step === "closed" || step === "reopened") drafts.closeDraft(id);
    if (step === "reopened") {
      drafts.openDraft(id);
      expect(useLandingDraftStore.getState().activeDraftId).toBe(id);
      mount(id, TRAYCER_PICK);
    }
    if (step === "another draft") drafts.createDraft(TRAYCER_PICK);
    if (step === "new refusal" || step === "delivered") {
      stages.clear(SURFACE);
      host.placementHostId = HOST_ID;
      host.realSubmit = ({ settled }) => {
        if (step === "new refusal") return { message: reason };
        settled?.(true);
        return null;
      };
      mount(id, TRAYCER_PICK);
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
      expect(host.submittedHost).toHaveBeenCalledTimes(1);
    }
    await act(async () => {
      balance.resolve({ data: null, isError: false });
      await balance.promise;
    });
    expect(host.readBalance).toHaveBeenCalledTimes(1);
    expect(host.startTask).not.toHaveBeenCalled();
    expect(draftById(id)?.content).toEqual(TYPED);
    expect(screen.queryAllByTestId("composer-host-notice")).toHaveLength(lines);
    if (lines) expect(screen.getByText(reason)).toBeTruthy();
    expect(error).toHaveBeenCalledTimes(toasts);
    if (step === "another draft") {
      expect(error.mock.calls[0]?.[0]).toBe("Message not sent. Try again.");
      openFromToast(error.mock.calls[0]?.[1]?.action, id);
    } else if (toasts) {
      expect(readStagedSandbox(SURFACE)?.sendTaken).toBe(false);
      expect(error).toHaveBeenCalledExactlyOnceWith(
        "Message not sent. Try again.",
      );
    }
  },
);

function openFromToast(action: ExternalToast["action"], id: string) {
  if (!action || typeof action !== "object" || !("onClick" in action))
    throw new Error("Missing draft action");
  expect(action).toMatchObject({ label: "Open draft" });
  expect(useLandingDraftStore.getState().activeDraftId).not.toBe(id);
  fireEvent.click(
    Object.assign(document.createElement("button"), {
      onclick: action.onClick,
    }),
  );
  expect(useLandingDraftStore.getState().activeDraftId).toBe(id);
}
