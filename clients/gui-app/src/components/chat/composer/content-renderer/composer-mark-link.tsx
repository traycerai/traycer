import type { MouseEvent, ReactNode } from "react";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { useOpenLink } from "@/lib/links/open-link";

/**
 * Route links through useOpenLink to avoid navigating the renderer. Keep the
 * hook in a separate component so applyMarks stays a plain function and its
 * module stays component-free.
 */
export function ComposerMarkLink(props: {
  readonly href: string;
  readonly children: ReactNode;
}): ReactNode {
  const openLink = useOpenLink();
  const open = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    void openLink(props.href, "markdown", event);
  };
  return (
    <a
      href={props.href}
      dir="ltr"
      className="underline decoration-1 underline-offset-2 [unicode-bidi:isolate]"
      rel="noopener noreferrer"
      onClick={open}
      onAuxClick={onMiddleClick(open)}
    >
      {props.children}
    </a>
  );
}
