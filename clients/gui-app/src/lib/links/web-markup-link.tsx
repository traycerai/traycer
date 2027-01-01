import { createElement, type MouseEvent, type ReactNode } from "react";
import { useOpenLink } from "@/lib/links/open-link";
import type { TrustedMarkupPropValue } from "@/lib/trusted-markup";

export function WebMarkupLink(props: {
  readonly attributes: Record<string, TrustedMarkupPropValue>;
  readonly href: string;
  readonly children: ReactNode;
}): ReactNode {
  const openLink = useOpenLink();
  return createElement(
    "a",
    {
      ...props.attributes,
      onClick: (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        void openLink(props.href, "markdown", event);
      },
    },
    props.children,
  );
}
