import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useBlockingLayerClaim } from "@/components/layout/shell/blocking-layer-claim";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import { useDialogSurfaceRef } from "@/components/ui/dialog-surfaces";
import { useOverlayFocusReturn } from "@/components/ui/overlay-focus-return";
import { resolveHostedTileOwningTab } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { cn } from "@/lib/utils";
import { useInertEpicShell } from "./use-inert-epic-shell";

/**
 * The window the migration shows over a task. It covers and blocks this task
 * alone, and gives the focus back as it closes. Keep it mounted with the task:
 * what it holds can then change without the window closing.
 */
export function TaskWindowFrame({
  tabId,
  open,
  view,
  onEscape,
  className,
  children,
  ...content
}: Omit<ComponentProps<typeof DialogPrimitive.Content>, "ref"> & {
  /** The tab of the task it covers. */
  readonly tabId: string;
  readonly open: boolean;
  /**
   * Names what the window shows. The focus goes to the window itself as it opens
   * and each time this changes, so a key pressed by chance answers nothing, and
   * comes back to it from the task's chats. `null` for a window that puts the
   * focus on its first button.
   */
  readonly view: string | null;
  /** `null` for a window Escape does not close. */
  readonly onEscape: (() => void) | null;
}): ReactNode {
  const surfaceRef = useDialogSurfaceRef<HTMLDivElement>(null);
  // The host's word opens and closes this, never a trigger, and a Radix dialog
  // gives focus back only to its trigger.
  const { ref: focusReturnRef, onCloseAutoFocus: returnFocusOnClose } =
    useOverlayFocusReturn(surfaceRef, undefined);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useInertEpicShell(rootRef, open);
  // The containment above is LOCAL - it inerts this epic's shell and nothing
  // else, which is what keeps the rest of the app usable behind a per-tab
  // migration. Document-level recognizers cannot see it, so this says out loud
  // what the `inert` attribute only says to one subtree: a surface the user is
  // required to address is up, and a gesture aimed past it is not theirs to
  // answer. Mounting the primitive with `modal={false}` is what makes this
  // necessary - the barrier every ordinary dialog raises is never raised here.
  useBlockingLayerClaim(open);
  const focusWindow = (): void => {
    rootRef.current
      ?.querySelector<HTMLElement>('[role="dialog"]')
      ?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (view === null) return;
    // A button that went away with the last view left the focus on the body.
    const { activeElement, body } = document;
    if (
      activeElement === body ||
      rootRef.current?.contains(activeElement) ||
      isInChatOf(tabId, activeElement)
    ) {
      focusWindow();
    }
  }, [tabId, view]);

  if (!open) return null;

  return (
    <DialogPrimitive.Root open modal={false}>
      <div
        ref={rootRef}
        data-testid="epic-migration-layer"
        className="absolute inset-0 isolate z-40"
      >
        <div
          data-slot="dialog-overlay"
          data-testid="epic-migration-overlay"
          // Inside the epic surface, below the title band: the window's
          // overlay inset (`window-chrome.css`) would leave its top uncovered.
          // The joined tab is this surface's own, so it takes the dim too.
          data-overlay-scope="surface"
          // Open while mounted: its fade-in plays, as the tab's dim does.
          data-state="open"
          className="absolute inset-0 bg-black/40 transition-opacity duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0"
        >
          <BackdropDimSource strength="40" />
        </div>
        <DialogPrimitive.Content
          {...content}
          ref={focusReturnRef}
          data-slot="dialog-content"
          data-testid="epic-migration-modal"
          onOpenAutoFocus={(event) => {
            if (view === null) return;
            event.preventDefault();
            focusWindow();
          }}
          onFocusOutside={({ target }) => {
            if (view !== null && isInChatOf(tabId, target)) focusWindow();
          }}
          onEscapeKeyDown={(event) => {
            const { target } = event;
            // The rest of the app stays usable, and an Escape there is its own.
            if (
              target === document.body ||
              (target instanceof Node && rootRef.current?.contains(target))
            ) {
              onEscape?.();
            }
          }}
          onCloseAutoFocus={returnFocusOnClose}
          className={cn(
            "absolute top-1/2 left-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl ring-1 ring-foreground/10 shadow-2xl outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
            className,
          )}
        >
          {children}
        </DialogPrimitive.Content>
      </div>
    </DialogPrimitive.Root>
  );
}

/**
 * Whether `target` is in a chat of the task. A chat is drawn beside the shell,
 * so `inert` does not reach it, and its message box takes the focus by itself
 * as it opens.
 */
function isInChatOf(tabId: string, target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    resolveHostedTileOwningTab(target)?.id === tabId
  );
}
