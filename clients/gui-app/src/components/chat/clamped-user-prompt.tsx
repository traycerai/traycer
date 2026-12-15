import type { StoreApi } from "zustand";
import { ChevronDown, ChevronUp } from "lucide-react";
import {
  useCallback,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTimestampsShown } from "./use-timestamp-drawn";

// Keep long prompts compact: ~3-4 lines (leading-7 ≈ 28px/line) stay visible
// before the bubble clamps and fades, with "Show more" revealing the rest.
const DISPLAY_MAX_HEIGHT_PX = 120;

export function ClampedUserPrompt({
  contentRef,
  findUnitId,
  plainText,
  expansion,
  children,
}: {
  readonly contentRef: RefObject<HTMLDivElement | null>;
  readonly findUnitId: string | undefined;
  readonly plainText: boolean;
  readonly expansion: StoreApi<boolean> | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const [isOverflowing, setIsOverflowing] = useState(false);
  // The first message mounts behind its opening copy. Keep the same
  // disclosure choice when the live row becomes the only copy.
  const [expanded, setExpanded] = useState(
    () => expansion?.getState() ?? false,
  );
  useLayoutEffect(() => expansion?.subscribe(setExpanded), [expansion]);
  // The room a bot's conversation keeps for the corner is part of the text's
  // height, and its coming or going changes no box the observer sees once the
  // text is clamped: measured again whenever it can change, with the setting.
  const timesShown = useTimestampsShown();
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (el === null) return;
    const check = (): void => {
      const next = el.scrollHeight > DISPLAY_MAX_HEIGHT_PX;
      setIsOverflowing((prev) => (prev === next ? prev : next));
    };
    const observer = new ResizeObserver(check);
    observer.observe(el);
    check();
    return () => observer.disconnect();
  }, [timesShown, contentRef]);

  const showExpanded = useCallback(
    (value: boolean) => {
      if (expansion) expansion.setState(value);
      else setExpanded(value);
    },
    [expansion],
  );

  // Only clamp while collapsed; expanding drops both the height cap and the
  // bottom fade so the full prompt is readable in place. The overflow probe
  // keeps measuring the (now uncapped) content, so the toggle stays visible.
  const clamped = isOverflowing && !expanded;
  return (
    <>
      <div
        ref={contentRef}
        data-chat-find-unit={findUnitId}
        // Plain text is the person's own lines, which end the bubble's
        // last line of text where a time in its corner can share it.
        data-courier-stamp-text={plainText ? "" : undefined}
        style={clamped ? { maxHeight: DISPLAY_MAX_HEIGHT_PX } : undefined}
        // A key reaching a control under the fade shows all of it, so
        // the focus is never hidden, nor the text scrolled inside it.
        onFocus={
          clamped
            ? (event) => {
                if (!event.target.matches(":focus-visible")) return;
                event.currentTarget.scrollTop = 0;
                showExpanded(true);
              }
            : undefined
        }
        className={cn(
          "min-w-0",
          clamped && [
            "overflow-hidden",
            "[mask-image:linear-gradient(to_bottom,black_calc(100%-3rem),transparent)]",
          ],
        )}
      >
        {children}
      </div>
      {isOverflowing ? (
        <ShowMoreToggle
          expanded={expanded}
          onToggle={() => showExpanded(!expanded)}
        />
      ) : null}
    </>
  );
}

function ShowMoreToggle({
  expanded,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  return (
    // The time in a bot's conversation takes its own line after it, and the
    // room the text keeps for the time stays whether it is drawn or not.
    <div data-courier-stamp-skip="" className="mt-1 flex justify-center">
      <Button
        type="button"
        variant="muted"
        size="xs"
        aria-expanded={expanded}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={onToggle}
      >
        {expanded ? (
          <ChevronUp className="size-3" aria-hidden />
        ) : (
          <ChevronDown className="size-3" aria-hidden />
        )}
        {expanded ? "Show less" : "Show more"}
      </Button>
    </div>
  );
}
