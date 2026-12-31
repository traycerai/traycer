import { expect, it, onTestFinished, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { appLogger } from "@/lib/logger";
import {
  mountComposer,
  typeComposerContent,
  clickComposerSend,
  sharedComposerMocks,
} from "./landing-composer-real-actions-harness";

it("reports the ordinary first Send account decision exactly once without a sandbox", async () => {
  const debug = vi.spyOn(appLogger, "debug");
  onTestFinished(() => debug.mockRestore());
  const { createEpic } = sharedComposerMocks();
  mountComposer(null, null);
  typeComposerContent();
  const traces = () =>
    debug.mock.calls.filter(([tag]) => tag === "[sandbox-delivery-trace]");
  expect(traces()).toHaveLength(0);
  await clickComposerSend();
  await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
  expect(traces()).toHaveLength(1);
  expect(traces()[0][1]).toMatchObject({
    kind: "computer",
    pages: [
      [
        expect.objectContaining({
          name: "accountDecision",
          scope: "full",
          choice: "named",
        }),
      ],
    ],
  });
});
