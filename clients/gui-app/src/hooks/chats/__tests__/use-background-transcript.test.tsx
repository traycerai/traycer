import "../../../../__tests__/test-browser-apis";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  useBackgroundTranscript,
  useBackgroundTranscriptLoad,
  type BackgroundTranscript,
} from "@/hooks/chats/use-background-transcript";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  background,
  COMPLETE,
  focused,
  installIdleQueue,
  readAtTheNewest,
  removeIdleQueue,
  settle,
} from "@/stores/chats/__tests__/background-transcript-fixtures";

beforeEach(installIdleQueue);
afterEach(() => {
  cleanup();
  removeIdleQueue();
});

type Props = Omit<Parameters<typeof useBackgroundTranscript>[0], "loaded"> & {
  readonly shown: boolean;
};

/** Both halves, as a chat's tile and the part of it on screen use them. */
function useLoadBehind({ shown, ...input }: Props): BackgroundTranscript {
  const behind = useBackgroundTranscript({ ...input, loaded: true });
  useBackgroundTranscriptLoad(behind.work, shown);
  return behind;
}

/** A chat showing Focused, with Detailed behind it. */
function mountHook(over: Partial<Props>) {
  const run = background(focused(COMPLETE));
  const initialProps: Props = {
    store: run.screenStore,
    transcripts: run.transcripts,
    exchangePeers: NO_EXCHANGE_PEERS,
    onScreen: "focused",
    shown: true,
    readOpening: readAtTheNewest,
    ...over,
  };
  const hook = renderHook((props: Props) => useLoadBehind(props), {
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
    expect(run.openBehind).not.toHaveBeenCalled();

    idleAfter(hook.result.current.onRowsDrawn);
    expect(run.openBehind.mock.calls).toEqual([["detailed"]]);
  });

  it("waits for the list to draw again after the person switches view", () => {
    const { run, hook, initialProps } = mountHook({});
    idleAfter(hook.result.current.onRowsDrawn);
    act(() => {
      run.becomeReady();
    });
    run.openBehind.mockClear();

    idleAfter(() => {
      hook.rerender({
        ...initialProps,
        store: run.behindStore,
        onScreen: "detailed",
      });
    });
    expect(run.openBehind).not.toHaveBeenCalled();

    idleAfter(hook.result.current.onRowsDrawn);
    expect(run.openBehind.mock.calls).toEqual([["focused"]]);
  });

  it("starts the load when the second view arrives after the list drew", () => {
    const { run, hook, initialProps } = mountHook({ transcripts: undefined });
    idleAfter(hook.result.current.onRowsDrawn);
    expect(run.openBehind).not.toHaveBeenCalled();

    idleAfter(() => {
      hook.rerender({ ...initialProps, transcripts: run.transcripts });
    });
    expect(run.openBehind.mock.calls).toEqual([["detailed"]]);
  });

  it("lets the loaded rows go when the chat is no longer shown", () => {
    const { run, hook, initialProps } = mountHook({});
    idleAfter(hook.result.current.onRowsDrawn);
    act(() => {
      run.becomeReady();
    });
    // jsdom's screen is taller than the chat's four rows.
    expect(run.hold.mock.calls).toEqual([[[0, 1, 2, 3]]]);
    for (const release of run.releases) expect(release).not.toHaveBeenCalled();

    act(() => {
      hook.rerender({ ...initialProps, shown: false });
    });
    for (const release of run.releases) expect(release).toHaveBeenCalledOnce();
  });

  it("ends a load under way when the chat is no longer shown", () => {
    const { run, hook, initialProps } = mountHook({});
    idleAfter(hook.result.current.onRowsDrawn);
    expect(run.giveWay).not.toHaveBeenCalled();

    act(() => {
      hook.rerender({ ...initialProps, shown: false });
    });
    expect(run.giveWay).toHaveBeenCalledOnce();
  });

  it("passes the reader's scroll to the load under way", () => {
    const { run, hook } = mountHook({});
    idleAfter(hook.result.current.onRowsDrawn);
    act(() => {
      hook.result.current.onReaderScrolled();
    });
    expect(run.giveWay).toHaveBeenCalledOnce();
  });

  it("ignores a scroll before the list has drawn", () => {
    const { run, hook } = mountHook({});
    act(() => {
      hook.result.current.onReaderScrolled();
    });
    idleAfter(hook.result.current.onRowsDrawn);
    expect(run.openBehind).toHaveBeenCalledOnce();
    expect(run.giveWay).not.toHaveBeenCalled();
  });

  it("keeps one scroll callback across renders", () => {
    const { hook, initialProps } = mountHook({});
    const first = hook.result.current.onReaderScrolled;
    expect(first).toEqual(expect.any(Function));
    act(() => {
      hook.rerender({ ...initialProps, exchangePeers: new Map() });
    });
    expect(hook.result.current.onReaderScrolled).toBe(first);
  });

  /** The hook's chat, with its reads of older Focused rows watched. */
  function mountWatchingPages() {
    const mounted = mountHook({});
    const readOlder = vi.fn<ChatSessionState["readOlderFocusedRows"]>(
      () => "done",
    );
    mounted.run.screenStore.setState({ readOlderFocusedRows: readOlder });
    return { ...mounted, readOlder };
  }

  function pass(ms: number): void {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  it("reads older Focused rows only while Focused is on screen", () => {
    const { run, hook, initialProps, readOlder } = mountWatchingPages();
    const show = (view: Partial<Props>): void => {
      act(() => {
        hook.rerender({ ...initialProps, ...view });
      });
      act(() => {
        hook.result.current.onRowsDrawn();
      });
    };
    pass(10_000);
    expect(readOlder).not.toHaveBeenCalled();

    show({});
    pass(1_999);
    expect(readOlder).not.toHaveBeenCalled();
    pass(1);
    expect(readOlder).toHaveBeenCalledOnce();

    show({ store: run.behindStore, onScreen: "detailed" });
    pass(10_000);
    expect(readOlder).toHaveBeenCalledOnce();

    show({});
    pass(2_000);
    expect(readOlder).toHaveBeenCalledTimes(2);
  });

  it("does not read them again when Detailed's own load starts anew", () => {
    const { run, hook, readOlder } = mountWatchingPages();
    idleAfter(hook.result.current.onRowsDrawn);
    expect(run.openBehind).toHaveBeenCalledOnce();

    idleAfter(hook.result.current.onReaderScrolled);
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    expect(readOlder).toHaveBeenCalledOnce();
  });
});
