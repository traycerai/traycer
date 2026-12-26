import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FailureRun } from "@/components/chat/segments/failure-run";
import {
  FailureAtEndContext,
  courierFailure,
  failedRow,
} from "@/components/courier/courier-failures";
import {
  errorId,
  failedRowAt,
  rateLimit,
} from "@/components/courier/__tests__/courier-failure-fixtures";
import {
  CourierSkinContext,
  CourierWorkingContext,
} from "@/components/courier/courier-skin-context";
import { TooltipProvider } from "@/components/ui/tooltip";

afterEach(cleanup);

describe("FailureRun with no word from the host", () => {
  it.each([
    { name: "a card where the conversation ends", atEnd: true, working: false },
    { name: "a line while the bot works again", atEnd: true, working: true },
    { name: "a line once more was said", atEnd: false, working: false },
  ])("is $name", ({ atEnd, working }) => {
    const error = rateLimit(1);
    render(
      <TooltipProvider>
        <CourierSkinContext value>
          <CourierWorkingContext value={working}>
            <FailureAtEndContext value={atEnd ? errorId(1) : null}>
              <FailureRun
                failures={[
                  courierFailure(failedRow(failedRowAt(1, 0, error)), error),
                ]}
              />
            </FailureAtEndContext>
          </CourierWorkingContext>
        </CourierSkinContext>
      </TooltipProvider>,
    );

    const stopped = atEnd && !working;
    expect(screen.queryByTestId("failure-card") !== null).toBe(stopped);
    expect(screen.queryByTestId("failure-line") !== null).toBe(!stopped);
  });
});
