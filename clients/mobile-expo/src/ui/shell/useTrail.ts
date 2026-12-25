import { type Dispatch, useEffect, useMemo, useRef } from "react";
import type { Frame, FrameAction, Place } from "./frame";

const KEPT = 50;

function spotOf(place: Place) {
  if (place.kind === "home") return "home";
  const inside =
    place.kind === "chat"
      ? place.chat.id
      : place.kind === "panel"
        ? place.panel
        : null;
  return JSON.stringify([place.kind, place.task.id, inside]);
}
function returnTo(place: Place): FrameAction {
  switch (place.kind) {
    case "home":
      return { type: "home" };
    case "chat":
      return { type: "chat", task: place.task, chat: place.chat, focus: null };
    case "panel":
      return { type: "panel", task: place.task, panel: place.panel };
    case "opening":
      return {
        type: "open",
        task: place.task,
        chatId: place.chatId,
        focus: null,
      };
  }
}

/** Steps back and forward through the pages this launch has shown. */
export function useTrail(frame: Frame, dispatch: Dispatch<FrameAction>) {
  const trail = useRef<{ past: Place[]; future: Place[]; here: Place }>({
    past: [],
    future: [],
    here: frame.place,
  });
  const latest = useRef(frame);
  useEffect(() => {
    latest.current = frame;
    const { here, past } = trail.current;
    trail.current.here = frame.place;
    if (spotOf(here) === spotOf(frame.place)) return;
    // The wait for a chat is not a page to come back to.
    if (here.kind !== "opening")
      trail.current.past = [...past.slice(1 - KEPT), here];
    trail.current.future = [];
  }, [frame]);
  return useMemo(() => {
    const step = (from: "past" | "future", to: "past" | "future") => {
      const { here } = trail.current;
      const list = trail.current[from];
      const at = list.findLastIndex(
        (place) =>
          spotOf(place) !== spotOf(here) &&
          (place.kind === "home" ||
            latest.current.tabs.some((tab) => tab.task.id === place.task.id)),
      );
      if (at < 0) return;
      const target = list[at];
      trail.current[from] = list.slice(0, at);
      trail.current[to] = [...trail.current[to], here];
      trail.current.here = target;
      dispatch(returnTo(target));
    };
    return {
      back: () => step("past", "future"),
      forward: () => step("future", "past"),
    };
  }, [dispatch]);
}
