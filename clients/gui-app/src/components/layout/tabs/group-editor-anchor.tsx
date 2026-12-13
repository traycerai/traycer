import {
  useMemo,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import {
  readNativeKeyboardInsetPx,
  subscribeNativeKeyboardState,
} from "@/lib/native-keyboard";
import type { SafeAreaInsets } from "@/lib/safe-area-insets";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { useGroupEditor } from "@/stores/tabs/group-editor-store";
import type { TabGroup } from "@/stores/tabs/tab-groups";
import { TabGroupEditor } from "./tab-group-editor";

/**
 * Puts a tab group's editor on its child, which it anchors to: a right-click
 * opens it, and so do F2, the context-menu key and Shift+F10 while the child
 * itself has focus. A right-click something inside already took (a tile's own
 * menu) is left to it.
 */
export function GroupEditorAnchor(props: {
  readonly groupId: string;
  readonly group: TabGroup;
  readonly onClose: (groupId: string) => void;
  /**
   * Enter and Space open it too, for an anchor with no action of its own (the
   * Activity view's label); a pointer click still does nothing.
   */
  readonly opensOnEnter: boolean;
  readonly children: ReactElement;
}): ReactNode {
  const { groupId, group } = props;
  const placement = useColumnOverlayPlacement("row");
  const { open, setOpen } = useGroupEditor(groupId);
  const collisionPadding = useKeyboardCollisionPadding();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor
        asChild
        onContextMenu={(event) => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            !opensEditor(event, props.opensOnEnter)
          ) {
            return;
          }
          event.preventDefault();
          setOpen(true);
        }}
      >
        {props.children}
      </PopoverAnchor>
      <PopoverContent
        side={placement?.side}
        align={placement?.align ?? "start"}
        collisionPadding={collisionPadding}
        className="w-fit max-w-xs"
      >
        <TabGroupEditor
          groupId={groupId}
          group={group}
          onClose={props.onClose}
          onDone={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * The device insets with the keyboard's strip added at the bottom, where the
 * keyboard covers the page without shrinking what the editor is placed in: the
 * installed iOS app, which overlays it and writes its height. The editor's
 * name field brings the keyboard up under a phone's list, and the editor, its
 * buttons included, keeps clear of it, above the row when there is no room
 * below it any more. A browser needs nothing here: placement already measures
 * the visual viewport, which the keyboard shrinks.
 */
function useKeyboardCollisionPadding(): SafeAreaInsets {
  const insets = useSafeAreaCollisionPadding();
  const overlaid = useSyncExternalStore(
    subscribeNativeKeyboardState,
    readNativeKeyboardInsetPx,
    noKeyboard,
  );
  return useMemo(
    () => (overlaid > insets.bottom ? { ...insets, bottom: overlaid } : insets),
    [overlaid, insets],
  );
}

function noKeyboard(): number {
  return 0;
}

function opensEditor(
  event: KeyboardEvent<HTMLElement>,
  opensOnEnter: boolean,
): boolean {
  return (
    event.key === "F2" ||
    event.key === "ContextMenu" ||
    (event.shiftKey && event.key === "F10") ||
    (opensOnEnter && (event.key === "Enter" || event.key === " "))
  );
}
