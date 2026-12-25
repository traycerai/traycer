import "../../../../__tests__/test-browser-apis";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { useBackgroundTranscript } from "@/hooks/chats/use-background-transcript";
import {
  background,
  COMPLETE,
  focused,
  installIdleQueue,
  removeIdleQueue,
  settle,
} from "@/stores/chats/__tests__/background-transcript-fixtures";

beforeEach(installIdleQueue);
afterEach(() => {
  cleanup();
  removeIdleQueue();
});

type Props = Parameters<typeof useBackgroundTranscript>[0];

/** A chat showing Focused, with Detailed behind it. */
function mountHook(over: Partial<Props>) {
  const run = background(focused(COMPLETE));
  const initialProps: Props = {
    store: run.screenStore,
    transcripts: run.transcripts,
    exchangePeers: NO_EXCHANGE_PEERS,
    onScreen: "focused",
    shown: true,
    ...over,
  };
  const hook = renderHook((props: Props) => useBackgroundTranscript(props), {
    initialProps,
  });
  return { run, hook, initialProps };
}

function idleAfter(change: () => void): void {
  act(() => {
    change();
  });
  act(() => {
    settle();
  });
}

describe("useBackgroundTranscript", () => {
  it("opens nothing until the list says it has drawn", () => {
    const { run, hook } = mountHook({});
    idleAfter(() => undefined);
    expect(run.open).not.toHaveBeenCalled();

    idleAfter(hook.result.current);
    expect(run.open.mock.calls).toEqual([["detailed"]]);
  });

  it("waits for the list to draw again after the person switches view", () => {
    const { run, hook, initialProps } = mountHook({});
    idleAfter(hook.result.current);
    act(() => {
      run.becomeReady();
    });
    run.open.mockClear();

    idleAfter(() => {
      hook.rerender({
        ...initialProps,
        store: run.behindStore,
        onScreen: "detailed",
      });
    });
    expect(run.open).not.toHaveBeenCalled();

    idleAfter(hook.result.current);
    expect(run.open.mock.calls).toEqual([["focused"]]);
  });

  it("starts the load when the second view arrives after the list drew", () => {
    const { run, hook, initialProps } = mountHook({ transcripts: undefined });
    idleAfter(hook.result.current);
    expect(run.open).not.toHaveBeenCalled();

    idleAfter(() => {
      hook.rerender({ ...initialProps, transcripts: run.transcripts });
    });
    expect(run.open.mock.calls).toEqual([["detailed"]]);
  });

  it("lets the loaded rows go when the chat is no longer shown", () => {
    const { run, hook, initialProps } = mountHook({});
    idleAfter(hook.result.current);
    act(() => {
      run.becomeReady();
    });
    // jsdom's screen is taller than the chat's four rows.
    expect(run.releases).toHaveLength(4);
    for (const release of run.releases) expect(release).not.toHaveBeenCalled();

    act(() => {
      hook.rerender({ ...initialProps, shown: false });
    });
    for (const release of run.releases) expect(release).toHaveBeenCalledOnce();
  });
});
