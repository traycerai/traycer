import { renderHook } from "@testing-library/react";
import { useLayoutEffect } from "react";
import type { LegendListReaderAnchor } from "@legendapp/list/react";
import { describe, expect, it, vi } from "vitest";
import { useCommittedReaderAnchor } from "../chat-reader-anchor-projection";

describe("committed reader anchor projection", () => {
  it("fences an old projection before the replacement's layout, without retiring its generation", () => {
    const anchor = (screenOffset: number): LegendListReaderAnchor => ({
      generation: 7,
      candidates: [
        {
          key: "live",
          captureKey: "saved",
          node: null,
          offsetInRow: 0,
          screenOffset,
        },
      ],
    });
    const first = anchor(10);
    const second = anchor(20);
    const canHold = vi.fn(() => true);
    const noteSupplied = vi.fn();
    let previous: LegendListReaderAnchor | undefined;
    const checks: Array<{
      old: boolean | undefined;
      current: boolean | undefined;
    }> = [];
    const { result, rerender, unmount } = renderHook<
      LegendListReaderAnchor | undefined,
      { value: LegendListReaderAnchor | undefined }
    >(
      ({ value }: { value: LegendListReaderAnchor | undefined }) => {
        const projection = useCommittedReaderAnchor({
          anchor: value,
          sourceIsCurrent: true,
          canHold,
          noteSupplied,
        });
        useLayoutEffect(() => {
          if (previous !== undefined) {
            checks.push({
              old: previous.canHold?.(),
              current: projection?.canHold?.(),
            });
          }
          previous = projection;
        }, [projection]);
        return projection;
      },
      { initialProps: { value: first } },
    );
    const original = result.current;
    expect(original?.canHold?.()).toBe(true);
    rerender({ value: first });
    expect(result.current).toBe(original);
    canHold.mockClear();

    rerender({ value: second });
    expect(checks).toEqual([{ old: false, current: true }]);
    expect(canHold).toHaveBeenCalledTimes(1);
    expect(canHold).toHaveBeenCalledWith(7);
    expect(noteSupplied).toHaveBeenLastCalledWith(
      7,
      [{ key: "live", captureKey: "saved" }],
      result.current,
    );

    const replacement = result.current;
    rerender({ value: undefined });
    expect(replacement?.canHold?.()).toBe(false);
    expect(noteSupplied).toHaveBeenLastCalledWith(null, undefined, undefined);
    unmount();
  });
});
