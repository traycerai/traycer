import type { MouseEvent, ReactNode } from "react";
import type { WorkItemRef } from "@traycer/protocol/host/factory-dashboard";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { workRefView } from "@/lib/factory-dashboard/factory-work-refs";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";

/**
 * A work item's result or a change's reference. A web page opens through the
 * app's link handling (in-app or external, as the person set it); anything
 * else is text, so an agent-written value never becomes a guessed link.
 */
export function WorkRefLink(props: {
  readonly workRef: WorkItemRef;
  readonly className: string | undefined;
}): ReactNode {
  const view = workRefView(props.workRef);
  const openLink = useOpenLink();
  if (view.href === null) {
    return (
      <span className={cn("min-w-0 truncate", props.className)}>
        {view.text}
      </span>
    );
  }
  const href = view.href;
  const open = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    void openLink(href, view.linkKind, event);
  };
  return (
    <a
      href={href}
      className={cn(
        "min-w-0 truncate text-foreground underline underline-offset-2 hover:text-primary",
        props.className,
      )}
      data-testid="factory-work-ref-link"
      onClick={open}
      onAuxClick={onMiddleClick(open)}
    >
      {view.text}
    </a>
  );
}
