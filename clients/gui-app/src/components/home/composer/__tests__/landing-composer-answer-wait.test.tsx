import { act, screen } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
import { ACCOUNT_PROBE_WAIT_MS } from "@/hooks/providers/use-signed-out-terminal-default-account";
import {
  handOffDraft,
  host,
  pressSend,
  TYPED,
  waitingName,
} from "./landing-composer-stage-fixture";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";

it.for(["timeout", "edit", "unmount"] as const)(
  "explains a Send that stopped waiting for an account after %s",
  async (end, { signal }) => {
    const { id, view, answerProviders } = await handOffDraft(signal, "codex");
    const error = vi.spyOn(toast, "error").mockReturnValue("notice");
    onTestFinished(() => {
      error.mockRestore();
      vi.useRealTimers();
    });
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    pressSend();
    const content =
      end === "edit"
        ? {
            ...TYPED,
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "edited" }],
              },
            ],
          }
        : TYPED;
    await act(async () => {
      if (end === "unmount") view.unmount();
      else if (end === "timeout")
        await vi.advanceTimersByTimeAsync(ACCOUNT_PROBE_WAIT_MS);
      else host.editContent?.(content, { from: 1, to: 1 });
    });
    expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
    expect(
      draftRuntimeRegistry.getOrHydrate(id)?.store.getState().content,
    ).toEqual(content);
    const message = "Message not sent. Try again.";
    if (end === "unmount")
      expect(error).toHaveBeenCalledExactlyOnceWith(
        message,
        expect.objectContaining({
          id: "landing-unsent-" + JSON.stringify(["user-a", id]),
          action: null,
        }),
      );
    else {
      expect(error).not.toHaveBeenCalled();
      expect(screen.queryAllByText(message)).toHaveLength(1);
      host.companyModels = "luna";
      answerProviders("company");
    }
    expect(host.submittedHost).not.toHaveBeenCalled();
  },
);
