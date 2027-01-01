import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  host,
  TRAYCER_PICK,
  NEW_STAGE,
  SURFACE,
  TYPED,
  mount,
  draftById,
  toolbar,
} from "./landing-composer-stage-fixture";

it.for(["staged", "creating"] as const)(
  "explains a stopped %s Send after leaving the composer with the draft open",
  async (phase) => {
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
        phase,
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
    await act(async () => {
      balance.resolve({ data: null, isError: false });
      await balance.promise;
    });
    expect(host.readBalance).toHaveBeenCalledTimes(1);
    expect(host.startTask).not.toHaveBeenCalled();
    expect(draftById(id)?.content).toEqual(TYPED);
    expect(readStagedSandbox(SURFACE)?.sendTaken).toBe(false);
    expect(error).toHaveBeenCalledExactlyOnceWith(
      "Message not sent. Try again.",
    );
  },
);
