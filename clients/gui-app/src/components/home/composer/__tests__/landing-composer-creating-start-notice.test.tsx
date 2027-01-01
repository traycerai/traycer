import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import {
  host,
  TRAYCER_PICK,
  NEW_STAGE,
  SURFACE,
  TYPED,
  mount,
  toolbar,
  signInUserA,
  composer,
} from "./landing-composer-stage-fixture";
import {
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";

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

async function offerStart() {
  signInUserA();
  const { autoStartByUser } = useSandboxShapeMemoryStore.getState();
  useSandboxShapeMemoryStore.setState({ autoStartByUser: {} });
  onTestFinished(() => {
    useSandboxShapeMemoryStore.setState({ autoStartByUser });
  });
  host.offersShapes = true;
  host.member = balance(100);
  host.harnesses = { harnesses: [{ id: "traycer", available: true }] };
  host.cloudModels = ["traycer-saved"];
  host.traycerHostModels = [{ slug: "traycer-saved", label: "Traycer A" }];
  const drafts = useLandingDraftStore.getState();
  const id = drafts.createDraft(TRAYCER_PICK);
  drafts.setDraftContent(id, TYPED, { from: 1, to: 1 });
  const view = mount(id, TRAYCER_PICK);
  act(() => {
    useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
  });
  await waitFor(() =>
    expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
  );
  act(() => {
    host.installEditor?.();
    host.snapshot?.();
    host.authored();
  });
  function refresh(credits: number) {
    host.member = balance(credits);
    view.rerender(composer(id, TRAYCER_PICK));
  }
  async function start(name: string) {
    const button = screen.getByRole("button", { name });
    const read = Promise.withResolvers<{
      data: AuthenticatedUser;
      isError: boolean;
    }>();
    host.readBalance.mockReturnValueOnce(read.promise);
    fireEvent.click(button);
    await act(async () => {
      refresh(0);
      read.resolve({ data: host.member ?? balance(0), isError: false });
      await read.promise;
    });
    expect(screen.getByTestId("composer-host-notice").textContent).toMatch(
      /credit/i,
    );
  }
  return { id, start, refresh };
}

async function stopSend(id: string) {
  const read = Promise.withResolvers<{ data: null; isError: boolean }>();
  host.readBalance.mockReturnValueOnce(read.promise);
  fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
  const content = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "edited" }] },
    ],
  };
  await act(async () => {
    host.editorJSON = content;
    host.editContent?.(content, { from: 1, to: 1 });
    read.resolve({ data: null, isError: false });
    await read.promise;
  });
  expect(screen.getByTestId("composer-host-notice").textContent).toContain(
    "Message not sent",
  );
  expect(
    draftRuntimeRegistry.getOrHydrate(id)?.store.getState().content,
  ).toEqual(content);
}

it.for(["Start once", "Always start when I type"])(
  "shows the later %s refusal over an undismissed Send",
  async (name) => {
    const { id, start } = await offerStart();
    await stopSend(id);
    await start(name);
    expect(host.readBalance).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTestId("composer-host-notice-dismiss"));
    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    expect(host.startTask).not.toHaveBeenCalled();
  },
);
it("shows only the latest refusal through Start once, Send and Start once", async () => {
  const { id, start, refresh } = await offerStart();
  await start("Start once");
  refresh(100);
  expect(screen.queryByTestId("composer-host-notice")).toBeNull();
  await stopSend(id);
  await start("Start once");
  expect(host.readBalance).toHaveBeenCalledTimes(3);
  refresh(100);
  expect(screen.queryByTestId("composer-host-notice")).toBeNull();
  expect(host.startTask).not.toHaveBeenCalled();
});
