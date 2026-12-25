import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { toast } from "../../parts";
import type { ViewerHandle } from "../artifacts/viewer/ArtifactViewer";
import type { ViewerPin } from "../artifacts/viewer/protocol";
import { useReveal } from "./reveal";

/**
 * The comments drawn on a page, and the way to the one asked for, which shows
 * even when it is resolved.
 */
export function usePins({
  artifactId,
  threadId,
  placed,
  viewer,
  reach,
}: {
  artifactId: string;
  /** The comment to land on. */
  threadId: string | null;
  /** Every comment with a place here, resolved ones too. */
  placed: readonly ViewerPin[];
  viewer: RefObject<ViewerHandle | null>;
  /** Whether the pin's page is on screen. If not, this turns to it. */
  reach: (pin: ViewerPin) => boolean;
}) {
  const [asked, setAsked] = useState(threadId);
  const due = useRef(threadId);
  const loaded = useRef(false);
  const pins = useMemo(
    () => placed.filter((pin) => !pin.resolved || pin.threadId === asked),
    [asked, placed],
  );
  function land(): void {
    const pin = pins.find((item) => item.threadId === due.current);
    if (!loaded.current || pin === undefined || !reach(pin)) return;
    due.current = null;
    viewer.current?.send({ type: "show-pin", threadId: pin.threadId });
  }
  const draw = useEffectEvent(() => {
    viewer.current?.send({ type: "pins", pins });
    land();
  });
  useEffect(() => draw(), [pins]);
  useReveal(artifactId, (id) => {
    if (!placed.some((pin) => pin.threadId === id)) {
      toast({ message: "This comment’s place is not shown here." });
      return;
    }
    due.current = id;
    if (id === asked) land();
    else setAsked(id);
  });
  return {
    pins,
    /** The page is drawn and hears what it is sent. */
    onReady: () => {
      loaded.current = true;
      viewer.current?.send({ type: "pins", pins });
      land();
    },
    /** The page is on its way out, or another one is on its way in. */
    onLeave: () => {
      loaded.current = false;
    },
  };
}
