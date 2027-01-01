import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
import {
  draftById,
  handOffDraft,
  host,
  TYPED,
} from "./landing-composer-stage-fixture";

it.for(["reentry", "placement change", "unmount"] as const)(
  "explains a stopped intro admission after %s without a second attempt",
  async (change, { signal }) => {
    const { id, view, signIn, answerProviders, redraw } = await handOffDraft(
      signal,
      "codex",
    );
    host.companyModels = "luna";
    answerProviders("company");
    const error = vi.spyOn(toast, "error").mockReturnValue("notice");
    onTestFinished(() => error.mockRestore());
    const admission = Promise.withResolvers<null>();
    host.admission.mockReturnValueOnce(admission.promise);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(host.admission).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (change === "reentry") await signIn.reenter();
      else if (change === "unmount") view.unmount();
      else {
        host.placementHostId = "other";
        redraw();
      }
      admission.resolve(null);
      await admission.promise;
    });
    expect(host.submittedHost).not.toHaveBeenCalled();
    expect(host.admission).toHaveBeenCalledTimes(1);
    expect(draftById(id)?.content).toEqual(TYPED);
    const message = "Message not sent. Try again.";
    if (change === "unmount")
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
    }
  },
);
