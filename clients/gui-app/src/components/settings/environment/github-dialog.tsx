import { useLayoutEffect, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import { dropSecondPress } from "./drop-second-press";

/** One of GitHub's windows: a sheet from the bottom where the screen is narrow. */
export function GithubDialog(props: {
  readonly title: string;
  /** `list` has room for the buttons beside every account. */
  readonly size: "question" | "list";
  readonly returnFocusTo: HTMLElement | null;
  readonly onClose: () => void;
  readonly footer: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { title, onClose, returnFocusTo } = props;
  const narrow = useIsMobileViewport();
  const { resolvedTheme, themePreset } = useResolvedTheme();
  // The second press of a double press must neither answer the window the first
  // opened nor reach the page behind one the first closed.
  useLayoutEffect(() => {
    dropSecondPress();
    return dropSecondPress;
  }, []);
  // Leave room for focus rings at the scroll edges without shifting the controls.
  const body = (
    <div className="-m-1 flex min-h-0 flex-col gap-4 overflow-y-auto p-1">
      {props.children}
    </div>
  );
  const footer = (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
      {props.footer}
    </div>
  );
  const onOpenChange = (open: boolean): void => {
    if (!open) onClose();
  };
  if (narrow)
    return (
      <Drawer direction="bottom" open onOpenChange={onOpenChange}>
        {/* Portalled to <body>, where the theme has to be named again. */}
        <DrawerContent
          data-mobile-shell-touch-scope=""
          data-theme={themePreset}
          className={cn(resolvedTheme === "dark" && "dark", "max-h-[85dvh]")}
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (!returnFocusTo?.isConnected) return;
            if (returnFocusTo.closest("[hidden]") !== null) return;
            event.preventDefault();
            returnFocusTo.focus({ preventScroll: true });
          }}
        >
          <div className="flex min-h-0 flex-col gap-4 px-4 pt-3 pb-safe-bottom-gutter">
            <DrawerTitle>{title}</DrawerTitle>
            {body}
            {footer}
          </div>
        </DrawerContent>
      </Drawer>
    );
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        returnFocusTo={returnFocusTo}
        aria-describedby={undefined}
        className={cn(
          "flex max-h-[min(85dvh,40rem)] flex-col",
          props.size === "list" ? "sm:max-w-[33.75rem]" : "sm:max-w-[28.75rem]",
        )}
      >
        <DialogTitle>{title}</DialogTitle>
        {body}
        {footer}
      </DialogContent>
    </Dialog>
  );
}

/** What stands left in a window's footer, away from the button that closes it. */
export function GithubDialogAside(props: {
  readonly children: ReactNode;
}): ReactNode {
  return <div className="mr-auto min-w-0">{props.children}</div>;
}

/** The box a window's rows stand in, each a list item. It scrolls by itself. */
export function GithubRows(props: {
  /** What it lists. Null where the window's title says it. */
  readonly label: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ul
      aria-label={props.label ?? undefined}
      className="flex min-h-0 min-w-0 flex-col divide-y overflow-y-auto rounded-lg border fade-more-below *:min-h-10 *:shrink-0 *:px-3 *:py-2.5"
    >
      {props.children}
    </ul>
  );
}

/** The arrow of a button that leaves the app for GitHub. */
export function OnGithub(): ReactNode {
  return <ArrowUpRight aria-hidden className="size-3.5" />;
}

/** A question's own two buttons. */
export function GithubAnswers(props: {
  readonly keep: string;
  readonly action: string;
  readonly pending: boolean;
  readonly onKeep: () => void;
  readonly onAction: () => void;
}): ReactNode {
  const { pending } = props;
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="default-touch"
        disabled={pending}
        onClick={props.onKeep}
      >
        {props.keep}
      </Button>
      <Button
        type="button"
        variant="destructive"
        size="default-touch"
        disabled={pending}
        onClick={props.onAction}
      >
        {props.action}
        {pending ? <MutedAgentSpinner /> : null}
      </Button>
    </>
  );
}
