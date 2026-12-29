import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectorServicesScopeKey } from "../use-connector-services";
import { useConnectorServicesWatch } from "../use-connector-services-watch";

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "viewer-1",
}));

const WATCH_MS = 15_000;
const ENVIRONMENT_ID = "env-1";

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

/**
 * `cards` watching cards over the one connectors read they share, which is
 * already answered. `read` counts the reads the watch sends.
 */
function mountWatch(watching: boolean, cards: 1 | 2) {
  const read = vi.fn<() => Promise<number>>(() => Promise.resolve(1));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = renderHook(
    (props: { readonly watching: boolean }) => {
      useQuery(
        queryOptions({
          queryKey: connectorServicesScopeKey(ENVIRONMENT_ID, "viewer-1"),
          queryFn: read,
          initialData: 0,
          staleTime: Number.POSITIVE_INFINITY,
        }),
      );
      useConnectorServicesWatch(ENVIRONMENT_ID, props.watching);
      // A second card on the same connectors; one without an id never reads.
      useConnectorServicesWatch(
        cards === 2 ? ENVIRONMENT_ID : null,
        props.watching,
      );
    },
    {
      initialProps: { watching },
      wrapper: (props: { readonly children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, props.children),
    },
  );
  return {
    read,
    watch: (next: boolean) => view.rerender({ watching: next }),
  };
}

async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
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
  it("does not read on mount, then reads every 15 seconds", async () => {
    const { read } = mountWatch(true, 1);
    expect(read).not.toHaveBeenCalled();

    await pass(WATCH_MS - 1);
    expect(read).not.toHaveBeenCalled();
    await pass(1);
    expect(read).toHaveBeenCalledTimes(1);
    await pass(WATCH_MS);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads nothing while it is not watching, and starts when it is", async () => {
    const { read, watch } = mountWatch(false, 1);
    await pass(WATCH_MS * 4);
    expect(read).not.toHaveBeenCalled();

    watch(true);
    await pass(WATCH_MS);
    expect(read).toHaveBeenCalledTimes(1);

    watch(false);
    await pass(WATCH_MS * 4);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reads nothing while the person is away, and reads at once on return", async () => {
    const { read } = mountWatch(true, 1);
    leaveWindow();
    await pass(WATCH_MS * 4);
    expect(read).not.toHaveBeenCalled();

    returnToWindow();
    await pass(0);
    expect(read).toHaveBeenCalledTimes(1);
    await pass(WATCH_MS);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("sends one read for two watching cards that return together", async () => {
    const { read } = mountWatch(true, 2);
    leaveWindow();
    returnToWindow();
    await pass(0);

    expect(read).toHaveBeenCalledTimes(1);
  });

  it("does not read on return when it is not watching", async () => {
    const { read } = mountWatch(false, 1);
    leaveWindow();
    returnToWindow();
    await pass(WATCH_MS * 2);
    expect(read).not.toHaveBeenCalled();
  });
});
