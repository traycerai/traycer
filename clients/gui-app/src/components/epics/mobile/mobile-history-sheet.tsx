import { useId, type ReactNode } from "react";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/** A sheet that rises from the bottom of the phone's History. */
export function MobileHistorySheet(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly role: "dialog" | "alertdialog";
  readonly title: string;
  readonly description: string | null;
  /** Beside the title. */
  readonly titleAction: ReactNode;
  /** Keeps one height while what is inside changes. */
  readonly fixedHeight: boolean;
  readonly footer: ReactNode;
  readonly children: ReactNode;
  /**
   * What slid over all of the above, and the way back from it, or null. The
   * phone's back button arrives as Escape and steps back before it closes.
   */
  readonly cover: {
    readonly node: ReactNode;
    readonly onBack: () => void;
  } | null;
}): ReactNode {
  const descriptionId = useId();
  const { cover, description } = props;
  return (
    <Drawer
      direction="bottom"
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      <DrawerContent
        role={props.role}
        data-mobile-shell-touch-scope=""
        className={props.fixedHeight ? "h-[85dvh]" : "max-h-[85dvh]"}
        aria-describedby={description === null ? undefined : descriptionId}
        onOpenAutoFocus={(event) => {
          // The sheet itself: a phone would raise its keyboard for a field.
          if (event.currentTarget instanceof HTMLElement) {
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
          }
        }}
        onEscapeKeyDown={(event) => {
          if (cover === null) return;
          event.preventDefault();
          cover.onBack();
        }}
      >
        <div className="contents" inert={cover !== null}>
          <div className="flex min-h-14 shrink-0 items-center gap-3 px-5 pt-1">
            <div className="min-w-0 flex-1">
              <DrawerTitle className="wrap-anywhere">{props.title}</DrawerTitle>
              {description === null ? null : (
                <DrawerDescription id={descriptionId}>
                  {description}
                </DrawerDescription>
              )}
            </div>
            {props.titleAction}
          </div>
          {props.children}
          <div className="flex shrink-0 flex-col gap-2 border-t border-border/60 px-5 pt-3 pb-safe-bottom-gutter">
            {props.footer}
          </div>
        </div>
        {cover?.node}
      </DrawerContent>
    </Drawer>
  );
}
