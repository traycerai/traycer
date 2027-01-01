import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  host,
  TRAYCER_PICK,
  NEW_STAGE,
  SURFACE,
  TYPED,
  mount,
} from "./landing-composer-stage-fixture";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";

it("keeps the edit made during the first intro admission in a browser", async () => {
  host.harnesses = { harnesses: [{ id: "traycer", available: true }] };
  host.cloudModels = ["traycer-saved"];
  host.traycerHostModels = [{ slug: "traycer-saved", label: "Traycer A" }];
  const drafts = useLandingDraftStore.getState();
  const id = drafts.createDraft(TRAYCER_PICK);
  drafts.setDraftContent(id, TYPED, { from: 1, to: 1 });
  mount(id, TRAYCER_PICK);
  const stages = useStagedSandboxStore.getState();
  act(() => {
    stages.stage(SURFACE, NEW_STAGE);
    stages.report(SURFACE, {
      ownerId: id,
      phase: "creating",
      draftStart: true,
      clientRequestId: "early",
    });
    host.installEditor?.();
    host.snapshot?.();
  });
  const admission = Promise.withResolvers<null>();
  host.admission.mockReturnValueOnce(admission.promise);
  fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
  expect(host.admission).toHaveBeenCalledTimes(1);
  expect(host.readBalance).not.toHaveBeenCalled();
  const edit = {
    ...TYPED,
    content: [
      { type: "paragraph", content: [{ type: "text", text: "later" }] },
    ],
  };
  await act(async () => {
    host.editorJSON = edit;
    host.editContent?.(edit, { from: 1, to: 1 });
    admission.resolve(null);
    await admission.promise;
  });
  expect(host.admission).toHaveBeenCalledTimes(1);
  expect(host.startTask).not.toHaveBeenCalled();
  expect(host.readBalance).not.toHaveBeenCalled();
  expect(
    draftRuntimeRegistry.getOrHydrate(id)?.store.getState().content,
  ).toEqual(edit);
  expect(screen.queryAllByText("Message not sent. Try again.")).toHaveLength(1);
});
