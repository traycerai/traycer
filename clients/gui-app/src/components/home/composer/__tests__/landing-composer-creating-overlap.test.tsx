import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  host,
  TRAYCER_PICK,
  NEW_STAGE,
  SURFACE,
  TYPED,
  mount,
  toolbar,
} from "./landing-composer-stage-fixture";
import * as balances from "@/hooks/sandboxes/use-team-bundle-balances";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";

function press() {
  fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
}

it.for(["replace", "keep"] as const)(
  "answers once when two Sends %s the sandbox during a team read",
  async (change) => {
    const team = Promise.withResolvers<number | null>();
    const read = vi.fn(() => team.promise);
    const spy = vi
      .spyOn(balances, "useReadTeamBundleBalance")
      .mockReturnValue(read);
    onTestFinished(() => {
      team.resolve(null);
      spy.mockRestore();
    });
    host.harnesses = { harnesses: [{ id: "traycer", available: true }] };
    host.cloudModels = ["traycer-saved"];
    host.traycerHostModels = [{ slug: "traycer-saved", label: "Traycer A" }];
    const drafts = useLandingDraftStore.getState();
    const id = drafts.createDraft(TRAYCER_PICK);
    drafts.setDraftContent(id, TYPED, { from: 1, to: 1 });
    mount(id, TRAYCER_PICK);
    const stages = useStagedSandboxStore.getState();
    act(() => {
      stages.stage(SURFACE, {
        ...NEW_STAGE,
        configuration: { kind: "team", teamId: "t", teamName: "Team" },
      });
      host.installEditor?.();
      host.snapshot?.();
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    const personal = Promise.resolve({ data: null, isError: false });
    host.readBalance.mockReturnValueOnce(personal);
    await act(async () => {
      press();
      // Finish the personal refresh while the team read stays outstanding.
      await personal;
    });
    expect(read).toHaveBeenCalledExactlyOnceWith("t");
    const edited = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "edited" }] },
      ],
    };
    act(() => {
      if (change === "replace") stages.stage(SURFACE, NEW_STAGE);
      host.editorJSON = edited;
      host.editContent?.(edited, { from: 1, to: 1 });
      if (change === "replace")
        stages.report(SURFACE, {
          phase: "creating",
          ownerId: id,
          draftStart: true,
          clientRequestId: "personal",
        });
    });
    if (change === "replace") {
      const fresh = Promise.resolve({ data: null, isError: false });
      host.readBalance.mockReturnValueOnce(fresh);
      await act(async () => {
        press();
        await fresh;
      });
    } else press();
    const count = () =>
      screen.queryAllByText("Message not sent. Try again.").length;
    const before = {
      launches: host.startTask.mock.calls.length,
      refusals: count(),
    };
    expect(read).toHaveBeenCalledTimes(1);
    if (change === "keep") {
      expect(host.startTask).not.toHaveBeenCalled();
      expect(count()).toBe(0);
    } else {
      expect
        .soft(
          host.startTask.mock.calls.length + count(),
          "new Send answered before the team read",
        )
        .toBe(1);
    }
    await act(async () => {
      team.resolve(null);
      await team.promise;
    });
    expect(
      host.startTask.mock.calls.length + count(),
      "one outcome after both reads",
    ).toBe(1);
    if (change === "replace") {
      expect({
        launches: host.startTask.mock.calls.length,
        refusals: count(),
      }).toEqual(before);
      expect(host.startTask.mock.calls[0]?.[0].text).toBe("edited");
    } else {
      expect(count()).toBe(1);
      expect(
        draftRuntimeRegistry.getOrHydrate(id)?.store.getState().content,
      ).toEqual(edited);
    }
  },
);
