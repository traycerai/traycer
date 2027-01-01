/**
 * Anchor rendering for message bodies in the comm-graph detail panels.
 *
 * FILE LINKS ARE NOT LINKS HERE, and that is the honest answer rather than a
 * shortcut. Chat can resolve `[source](./src/a.ts)` because a chat tile knows
 * its own worktree roots; this panel cannot. It is epic-scoped and fans in
 * across hosts, so a relative path in a captured message belongs to whichever
 * agent sent it, on whichever host, with whichever worktree binding - none of
 * which this surface has.
 *
 * Show the link label as copyable text with the path in the tooltip.
 * Without a policy the shared anchor silently swallows clicks, and a
 * declining policy would toast on each one.
 *
 * External links are untouched: those the shared anchor CAN open (through the
 * runner host), with no surface policy needed.
 */
import type { ReactNode } from "react";
import { MarkdownAnchor } from "@/markdown/components/markdown-anchor";
import { classifyHref } from "@/markdown/links/classify-href";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

export function CommGraphMarkdownAnchor(props: Record<string, unknown>) {
  const href = typeof props.href === "string" ? props.href : undefined;
  const children = props.children as ReactNode;
  if (href !== undefined && classifyHref(href).kind === "file") {
    return (
      // The href goes in the hint so the path itself stays recoverable. The
      // app mounts a `TooltipProvider` at its root, so the wrapper is always
      // renderable here.
      <TooltipWrapper
        label={`${href} - file links can't be resolved here; this panel isn't bound to a folder`}
        side="bottom"
        sideOffset={4}
        align="center"
      >
        <span
          data-testid="comm-graph-unresolvable-link"
          className="cursor-default underline decoration-dotted underline-offset-2 opacity-70"
        >
          {children}
        </span>
      </TooltipWrapper>
    );
  }
  return (
    <MarkdownAnchor
      href={href}
      title={typeof props.title === "string" ? props.title : undefined}
      className={
        typeof props.className === "string" ? props.className : undefined
      }
    >
      {children}
    </MarkdownAnchor>
  );
}
