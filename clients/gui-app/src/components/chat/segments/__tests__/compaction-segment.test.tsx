import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CompactionSegment } from "../compaction-segment";

describe("<CompactionSegment />", () => {
  afterEach(() => {
    cleanup();
  });

  it("reports a completed compaction with its before/after metrics", () => {
    render(
      <CompactionSegment
        status="completed"
        notApplied={false}
        trigger="manual"
        preTokens={120000}
        postTokens={30000}
        durationMs={85000}
        summary={null}
        error={null}
        findUnitId={null}
      />,
    );

    expect(screen.getByText("Older messages summarized")).toBeDefined();
    // Token grouping is locale-dependent, so match the shape, not the digits.
    expect(screen.getByText(/→ .* tokens · 1m 25s/)).toBeDefined();
  });

  // The failure this guards: a compaction that died mid-flight (provider 529,
  // for instance) used to render the success bar, so the transcript claimed the
  // context had been folded when it had not.
  it("says a failed compaction failed instead of claiming success", () => {
    render(
      <CompactionSegment
        status="errored"
        notApplied={false}
        trigger="manual"
        preTokens={120000}
        postTokens={null}
        durationMs={null}
        summary={null}
        error="Error during compaction: API Error: 529 Overloaded."
        findUnitId={null}
      />,
    );

    expect(screen.getByText("Couldn't summarize older messages")).toBeDefined();
    expect(screen.queryByText("Older messages summarized")).toBeNull();
    expect(
      screen.getByText("Error during compaction: API Error: 529 Overloaded."),
    ).toBeDefined();
  });

  // A stale summary carried over from the started event is not a result, so a
  // failed bar must not offer it for expansion.
  it("offers no summary expander on a failed compaction", () => {
    render(
      <CompactionSegment
        status="errored"
        notApplied={false}
        trigger="manual"
        preTokens={null}
        postTokens={null}
        durationMs={null}
        summary="Half-written summary"
        error="Couldn't summarize older messages"
        findUnitId={null}
      />,
    );

    expect(screen.queryByRole("button")).toBeNull();
  });

  it("labels an unknown trigger's not-applied compaction like a manual one", () => {
    render(
      <CompactionSegment
        status="errored"
        notApplied
        trigger={null}
        preTokens={null}
        postTokens={null}
        durationMs={null}
        summary={null}
        error="Copilot did not apply this compaction."
        findUnitId={null}
      />,
    );

    expect(screen.getByText("Older messages not summarized")).toBeDefined();
  });
});
