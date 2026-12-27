import type { RefObject } from "react";
import type { ChatTranscriptLayoutHandle } from "@/components/chat/chat-messages";
import type { MeasuredElement } from "@/hooks/ui/use-measured-element-height";
import { use, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { TranscriptShownContext } from "@/components/chat/transcript-shown-context";
import { useLiveTranscript } from "@/components/epic-canvas/surface-host/opening-record";
import { useTileBodyVisibleWhile } from "@/components/epic-canvas/hooks/use-tile-body-visible";

function firstLayout(alreadyShown: boolean) {
  const listeners = new Set<() => void>();
  let laidOut = false;
  let presented = alreadyShown;
  let pending = 0;
  function notify(): void {
    listeners.forEach((listener) => listener());
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    status: (): "waiting" | "ready" | "shown" => {
      if (presented) return "shown";
      return laidOut && pending === 0 ? "ready" : "waiting";
    },
    reveal() {
      if (pending !== 0) return;
      presented = true;
      notify();
    },
    hold: () => {
      pending++;
      notify();
      return () => {
        pending--;
        notify();
      };
    },
    measure() {
      laidOut = true;
      notify();
      return () => {
        laidOut = false;
      };
    },
  };
}

/**
 * Mount the ordinary chat at its final size behind the loading state. Children
 * register in layout, before this parent checks for outstanding work. Empty
 * conversations have no list to measure. Once revealed, neither a reconnect
 * nor a change of model can cover an already visible conversation.
 */
export function useFirstChatPaint(input: {
  readonly canResume: () => boolean;
  readonly loaded: boolean;
  readonly opening: boolean;
  readonly dock: MeasuredElement;
  readonly transcript: RefObject<ChatTranscriptLayoutHandle | null>;
}) {
  const { loaded, opening, dock, transcript } = input;
  const inherited = use(TranscriptShownContext);
  const [, listener] = useLiveTranscript();
  // Sample once, before a child can measure rows behind this mount's cover.
  const [layout] = useState(() => firstLayout(loaded && input.canResume()));
  const status = useSyncExternalStore(
    layout.subscribe,
    layout.status,
    layout.status,
  );
  const [startedOpening] = useState(opening || inherited !== null);
  const waiting = loaded && !startedOpening && !opening && status !== "shown";
  const visible = useTileBodyVisibleWhile(waiting);
  useLayoutEffect(() => {
    if (visible) return layout.measure();
  }, [visible, layout]);
  const canFinish = visible && status === "ready";
  const { element, height, setHeight } = dock;
  // The eligible editor inserts the prefix in child layout. Its wrapping
  // can change the inset after the list has measured the saved position.
  useLayoutEffect(() => {
    if (!canFinish) return;
    function insetChanged(): boolean {
      const measured = element
        ? Math.ceil(element.getBoundingClientRect().height)
        : 0;
      if (measured <= 0 || measured === height) return false;
      setHeight(() => measured);
      return true;
    }
    if (insetChanged()) return;
    // A layout wait expires after 120 moving frames. Ask again instead of
    // revealing the temporary position. A wrapped key can beat ResizeObserver.
    let current = true;
    function settle(): void {
      const handle = transcript.current;
      // The closed tab's reading place can already be drawn while its
      // restore command is still waiting for the list to acknowledge it.
      if (handle === null || handle.showsClosedReading?.())
        return layout.reveal();
      void handle.whenLaidOut().then((outcome) => {
        if (!current || outcome === "hidden" || insetChanged()) return;
        if (outcome === "laid-out" && handle === transcript.current)
          layout.reveal();
        else settle();
      });
    }
    settle();
    return () => {
      current = false;
    };
  }, [canFinish, layout, element, height, setHeight, transcript]);
  return {
    waiting,
    readyForTyping: !waiting || visible,
    hold: waiting ? layout.hold : null,
    transcript: waiting ? listener : inherited,
  };
}
