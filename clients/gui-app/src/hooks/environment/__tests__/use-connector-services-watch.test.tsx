import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnectorServicesWatch } from "../use-connector-services-watch";

const WATCH_MS = 15_000;

let focused = true;

function leaveWindow(): void {
  act(() => {
    focused = false;
    window.dispatchEvent(new Event("blur"));
  });
}

function returnToWindow(): void {
  act(() => {
    focused = true;
    window.dispatchEvent(new Event("focus"));
  });
}

function mountWatch(watching: boolean) {
  const refetch = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const view = renderHook(
    (props: { readonly watching: boolean }) =>
      useConnectorServicesWatch(refetch, props.watching),
    { initialProps: { watching } },
  );
  return {
    refetch,
    watch: (next: boolean) => view.rerender({ watching: next }),
  };
}

beforeEach(() => {
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useConnectorServicesWatch", () => {
  it("does not read on mount, then reads every 15 seconds", () => {
    const { refetch } = mountWatch(true);
    expect(refetch).not.toHaveBeenCalled();

    vi.advanceTimersByTime(WATCH_MS - 1);
    expect(refetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(WATCH_MS);
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it("reads nothing while it is not watching, and starts when it is", () => {
    const { refetch, watch } = mountWatch(false);
    vi.advanceTimersByTime(WATCH_MS * 4);
    expect(refetch).not.toHaveBeenCalled();

    watch(true);
    vi.advanceTimersByTime(WATCH_MS);
    expect(refetch).toHaveBeenCalledTimes(1);

    watch(false);
    vi.advanceTimersByTime(WATCH_MS * 4);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("reads nothing while the person is away, and reads at once on return", () => {
    const { refetch } = mountWatch(true);
    leaveWindow();
    vi.advanceTimersByTime(WATCH_MS * 4);
    expect(refetch).not.toHaveBeenCalled();

    returnToWindow();
    expect(refetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(WATCH_MS);
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it("does not read on return when it is not watching", () => {
    const { refetch } = mountWatch(false);
    leaveWindow();
    returnToWindow();
    vi.advanceTimersByTime(WATCH_MS * 2);
    expect(refetch).not.toHaveBeenCalled();
  });
});
