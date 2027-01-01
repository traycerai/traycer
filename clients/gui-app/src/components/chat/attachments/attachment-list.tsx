import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button";

/**
 * Everything attached to the message being written, each with its own Remove.
 * It takes the shelf's place in the message box until Done.
 */
export function AttachmentList(props: {
  readonly title: string;
  readonly onRemoveAll: () => void;
  /** Whether the message is being sent, so nothing in it can change. */
  readonly locked: boolean;
  readonly onDone: () => void;
  /** What was just taken off, while that can be undone. */
  readonly removed: {
    readonly label: string;
    readonly onUndo: () => void;
  } | null;
  readonly images: ReactNode;
  readonly places: ReadonlyArray<{
    readonly key: string;
    readonly name: string;
    readonly rows: ReactNode;
  }>;
}): ReactNode {
  const { removed, onDone } = props;
  const listRef = useRef<HTMLDivElement>(null);
  const empty = props.images === null && props.places.length === 0;
  // A key's press removed the control it was on: the list takes the focus
  // that fell to the page, and one in the message box stays there.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) listRef.current?.focus();
  }, [props.title, removed, props.locked]);
  // Its Escape closes it, before that of the surface behind.
  useLayoutEffect(() => listRef.current?.focus({ preventScroll: true }), []);
  const closeOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    // The surface behind has an Escape of its own.
    event.stopPropagation();
    onDone();
  });
  useEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const listen = (event: KeyboardEvent) => closeOnEscape(event);
    list.addEventListener("keydown", listen);
    return () => list.removeEventListener("keydown", listen);
  }, []);
  return (
    <div
      ref={listRef}
      data-attachment-list=""
      role="group"
      aria-label="Attachments"
      tabIndex={-1}
      className="flex w-full min-w-0 flex-col gap-1 rounded-xl bg-foreground/5 p-2 outline-none"
    >
      <div className="flex min-w-0 items-center gap-1 ps-1">
        <span className="min-w-0 flex-1 truncate text-ui-sm font-semibold">
          {props.title}
        </span>
        {empty ? null : (
          <Button
            type="button"
            variant="muted-destructive"
            size="xs"
            disabled={props.locked}
            onMouseDown={(event) => event.preventDefault()}
            onClick={props.onRemoveAll}
          >
            Remove all
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onDone}
        >
          Done
        </Button>
      </div>
      {empty ? null : (
        <div className="flex max-h-[min(40vh,20rem)] min-w-0 flex-col gap-1 overflow-y-auto overscroll-y-contain px-1">
          {props.images === null ? null : (
            <div className="flex flex-wrap gap-2 py-1">{props.images}</div>
          )}
          {props.places.map((place) => (
            <section key={place.key} className="min-w-0">
              <h3 className="truncate pt-1 text-ui-xs font-medium text-muted-foreground">
                {place.name}
              </h3>
              {place.rows}
            </section>
          ))}
        </div>
      )}
      {removed === null ? null : (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-lg bg-foreground/5 py-1 ps-2.5 pe-1 text-ui-xs text-muted-foreground"
        >
          {removed.label}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={props.locked}
            onMouseDown={(event) => event.preventDefault()}
            onClick={removed.onUndo}
          >
            Undo
          </Button>
        </div>
      )}
    </div>
  );
}
