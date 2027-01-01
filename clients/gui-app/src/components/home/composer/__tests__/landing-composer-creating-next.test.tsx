import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { readStartPageOpening } from "@/stores/sandboxes/opening-send-store";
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
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import * as signIn from "@/hooks/sandboxes/use-staged-send-sign-in-check";
import { useAuthStore } from "@/stores/auth/auth-store";

const failures = ["edit", "credit", "rejected", "timeout"] as const;
function typeText(text: string) {
  const content = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
  act(() => {
    host.editorJSON = content;
    host.editContent?.(content, { from: 1, to: 1 });
  });
  return content;
}

function press() {
  fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
}

it.for(
  failures.flatMap((failure) =>
    [false, true].map((edit) => ({ failure, edit })),
  ),
)(
  "retires a settled $failure refusal when the next message is taken (edit $edit)",
  async ({ failure, edit }) => {
    host.harnesses = { harnesses: [{ id: "traycer", available: true }] };
    host.cloudModels = ["traycer-saved"];
    host.traycerHostModels = [{ slug: "traycer-saved", label: "Traycer A" }];
    host.placementAdmits = false;
    const { profile, status } = useAuthStore.getState();
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "user-a",
        userName: "user-a",
        email: "user-a@example.test",
      },
    });
    onTestFinished(() => useAuthStore.setState({ profile, status }));
    const drafts = useLandingDraftStore.getState();
    const id = drafts.createDraft(TRAYCER_PICK);
    drafts.setDraftContent(id, TYPED, { from: 1, to: 1 });
    const short = {
      kind: "refused" as const,
      message: "Not enough credits",
      action: null,
    };
    const beforeSend = vi
      .fn()
      .mockResolvedValueOnce(short)
      .mockResolvedValue(null);
    const useCheck = signIn.useStagedSendSignInCheck;
    const spy = vi
      .spyOn(signIn, "useStagedSendSignInCheck")
      .mockImplementation(function useCredit(input) {
        const gate = useCheck(input);
        return failure === "credit"
          ? { ...gate, check: () => short, beforeSend }
          : gate;
      });
    onTestFinished(() => spy.mockRestore());
    mount(id, TRAYCER_PICK);
    act(() => {
      const stages = useStagedSandboxStore.getState();
      stages.stage(SURFACE, NEW_STAGE);
      stages.report(SURFACE, {
        phase: "creating",
        ownerId: id,
        sendTaken: false,
      });
      host.installEditor?.();
      host.snapshot?.();
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    let content = TYPED;
    const read = Promise.withResolvers<null>();
    if (failure === "edit")
      host.readBalance.mockReturnValueOnce(
        read.promise.then(() => ({ data: null, isError: false })),
      );
    else host.admission.mockReturnValueOnce(read.promise);
    await act(async () => {
      press();
      if (failure === "edit") {
        expect(host.readBalance).toHaveBeenCalledTimes(1);
        content = typeText("first edit");
      }
      if (failure === "timeout")
        read.reject(new DOMException("Read timed out", "TimeoutError"));
      else if (failure === "rejected") read.reject(new Error("read failed"));
      else read.resolve(null);
      await read.promise.catch(() => null);
    });
    const notice =
      failure === "credit" ? short.message : "Message not sent. Try again.";
    expect(screen.queryAllByText(notice)).toHaveLength(1);
    expect(readStagedSandbox(SURFACE)?.sendTaken).toBe(false);
    expect(
      draftRuntimeRegistry.getOrHydrate(id)?.store.getState().content,
    ).toEqual(content);
    if (edit) content = typeText("next edit");
    const second = Promise.withResolvers<null>();
    host.admission.mockReturnValueOnce(second.promise);
    press();
    expect.soft(screen.queryAllByText(notice)).toHaveLength(0);
    await act(async () => {
      second.resolve(null);
      await second.promise;
    });
    expect(host.admission).toHaveBeenCalledTimes(2);
    expect(host.startTask).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      sendTaken: true,
      ownerId: id,
    });
    expect(readStagedSandbox(SURFACE)?.chatLaunch).toBeTruthy();
    expect(readStartPageOpening(id)?.content).toEqual(content);
    expect(screen.getByTestId("opening-chat").textContent).not.toContain(
      notice,
    );
    expect(screen.queryAllByText(notice)).toHaveLength(0);
  },
);
