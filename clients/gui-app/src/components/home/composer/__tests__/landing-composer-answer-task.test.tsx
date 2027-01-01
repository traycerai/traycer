import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { toast } from "sonner";
import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi, onTestFinished } from "vitest";
import {
  sendingAttempt,
  sendingBeginInput,
} from "@/stores/home/__tests__/sending-draft-fixture";
import {
  draftById,
  NEW_STAGE,
  SURFACE,
  handOffDraft,
  host,
  TYPED,
} from "./landing-composer-stage-fixture";
import * as staged from "@/components/composer/use-staged-sandbox-send";

const message = "Message not sent. Try again.";

async function ready(signal: AbortSignal) {
  const draft = await handOffDraft(signal, "codex");
  host.companyModels = "luna";
  draft.answerProviders("company");
  expect(draft.read().disabled).toBe(false);
  return draft;
}

function send() {
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

it.for(["before", "after"] as const)(
  "answers a stopped Send once (task admission %s)",
  async (when, { signal }) => {
    const { id } = await ready(signal);
    const begin = vi.fn(() => when !== "before");
    host.realBeginTask = begin;
    const outcome = Promise.withResolvers<void>();
    host.realSubmit = ({ settled }) => {
      void outcome.promise.then(() => settled?.(false));
      return null;
    };
    send();
    expect(begin).toHaveBeenCalledTimes(1);
    expect(host.submittedHost).toHaveBeenCalledTimes(when === "after" ? 1 : 0);
    if (when === "after") {
      expect(screen.queryByText(message)).toBeNull();
      await act(async () => {
        outcome.resolve();
        await outcome.promise;
      });
    }
    expect(draftById(id)?.content).toEqual(TYPED);
    expect(screen.queryAllByText(message)).toHaveLength(1);
  },
);

it("answers Send while Retry owns the handoff without inviting another send", async ({
  signal,
}) => {
  const { id } = await ready(signal);
  const busy = vi.spyOn(staged, "stagedHandoffRetryBusy").mockReturnValue(true);
  const info = vi.spyOn(toast, "info").mockReturnValue("notice");
  onTestFinished(() => {
    busy.mockRestore();
    info.mockRestore();
  });
  const begin = vi.fn(() => true);
  host.realBeginTask = begin;
  send();
  expect(begin).not.toHaveBeenCalled();
  expect(host.submittedHost).not.toHaveBeenCalled();
  expect(draftById(id)?.content).toEqual(TYPED);
  expect(screen.queryByText(message)).toBeNull();
  expect(info).toHaveBeenCalledExactlyOnceWith("Retry is still in progress.");
});

it("explains Retry when the failed task belongs to another computer", async ({
  signal,
}) => {
  const { id } = await ready(signal);
  host.realBeginTask = ({ runtime, content }) => {
    const task = runtime.pendingTask;
    const attempt = sendingAttempt(id, content);
    const hostId = "earlier-computer";
    expect(
      task.begin({
        ...sendingBeginInput(content),
        hostId,
        userId: "user-a",
        saveHandoff: () => true,
      }),
    ).toBe(true);
    task.attach(attempt, hostId);
    task.filesStopped(attempt, "Missing file");
    task.finish(attempt);
    return false;
  };
  send();
  expect(screen.queryByText(message)).toBeNull();
  const error = vi.spyOn(toast, "error").mockReturnValue("notice");
  onTestFinished(() => error.mockRestore());
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.getByText("Missing file")).toBeTruthy();
  expect(host.submittedHost).not.toHaveBeenCalled();
  expect(draftById(id)?.content).toEqual(TYPED);
  expect(error).toHaveBeenCalledExactlyOnceWith(
    "Switch back to the previous computer to retry.",
  );
});

it("leaves the old computer refusal behind when a new sandbox takes the draft", async ({
  signal,
}) => {
  const { id } = await ready(signal);
  const message = "Update Traycer on the other computer.";
  host.realSubmit = () => ({ message });
  send();
  expect(screen.getByText(message)).toBeTruthy();
  host.placementAdmits = false;
  act(() => {
    const stages = useStagedSandboxStore.getState();
    stages.stage(SURFACE, NEW_STAGE);
    stages.report(SURFACE, {
      phase: "creating",
      ownerId: id,
      sendTaken: false,
    });
  });
  expect(screen.getByText(message)).toBeTruthy();
  const read = Promise.resolve({ data: host.member, isError: false });
  host.readBalance.mockReturnValueOnce(read);
  await act(async () => {
    send();
    await read;
  });
  expect(readStagedSandbox(SURFACE)?.sendTaken).toBe(true);
  expect(host.submittedHost).toHaveBeenCalledTimes(1);
  expect(host.startTask).not.toHaveBeenCalled();
  expect(screen.getByTestId("opening-chat").textContent).not.toContain(message);
  expect(screen.queryByText(message)).toBeNull();
});
