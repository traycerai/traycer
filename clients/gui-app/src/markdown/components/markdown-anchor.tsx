import {
  use,
  useCallback,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import type { ChatFileLinkScope } from "@/components/chat/chat-file-link-targets";
import {
  ChatFileLinkScopeContext,
  useFileLinkDragSource,
} from "@/components/chat/use-file-link-drag-source";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";
import {
  classifyHref,
  type ClassifiedHref,
} from "@/markdown/links/classify-href";
import { MarkdownLinkContext } from "@/markdown/links/markdown-link-context";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { extractText } from "./extract-react-node-text";
import { WebLinkContextMenu } from "@/markdown/components/web-link-context-menu";

const MARKDOWN_LINK_REPORT_CONTEXT = createReportIssueContext({
  title: "Markdown link could not be opened",
  message: "The requested markdown link could not be opened.",
  code: null,
  source: "Markdown link",
});

interface MarkdownAnchorProps {
  href?: string;
  title?: string;
  className?: string;
  children?: ReactNode;
  node?: unknown;
  [key: string]: unknown;
}

/**
 * Anchor renderer for all markdown surfaces. React-markdown's default `<a>`
 * lets the browser perform a real navigation on click, which in this SPA
 * unloads the React app (the chat-link routing crash). We intercept every
 * click and route links that leave the current document explicitly:
 *
 * - web-safe links (`http(s):`, `mailto:`) go to {@link useOpenLink}, which
 *   opens them in a browser tile or the OS browser per the user's setting;
 * - file links (bare paths, rooted paths, Windows drives, `file://` URIs) are
 *   handed to the surface's `MarkdownLinkContext` policy.
 *
 * A BLANK href never reaches the DOM ({@link navigableHref}): `<a href="">`
 * resolves to the current document, so a click on one navigates for real and
 * unloads the app - the same crash, reached without any scheme we could route.
 */
export function MarkdownAnchor({
  href,
  title,
  className,
  children,
}: MarkdownAnchorProps) {
  const linkPolicy = use(MarkdownLinkContext);
  const chatFileLinkScope = use(ChatFileLinkScopeContext);
  const openLink = useOpenLink();
  const coarsePointer = useCoarsePointer();

  const reportIssueAvailable = useDesktopDialogStore(
    (state) => state.reportIssueAvailable,
  );
  // `defaultUrlTransform` empties every href it rejects, and an empty href is
  // not inert - it points at the current document, so the browser treats a
  // click as a real navigation and the whole renderer reloads. Drop the
  // attribute instead, the way the sanitize layer already does for a rejected
  // scheme: an anchor with no href has nothing to navigate to, whatever the
  // event (click, keyboard, middle-click).
  const navigableHref =
    href === undefined || href.trim().length === 0 ? undefined : href;
  const routeLinkClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>): void => {
      // Same-document anchors should keep native browser hash scrolling.
      // Links that leave the current surface are routed explicitly below.
      if (navigableHref === undefined) return;

      const classified = classifyHref(navigableHref);
      if (classified.kind === "default") return;

      event.preventDefault();
      event.stopPropagation();
      if (classified.kind === "ignore") return;

      if (classified.kind === "file") {
        // `openFileLink` returns `false` when the surface can't resolve the
        // link (path outside the workspace, a directory ref, a torn-down tab).
        // `preventDefault` already swallowed the native navigation, so without
        // feedback that click is a silent no-op - surface a subtle toast. A
        // missing policy (`undefined`) is left silent: the surface simply opts
        // out of file routing.
        const opened = linkPolicy?.openFileLink({
          path: classified.path,
          line: classified.line,
          col: classified.col,
          isDirectory: false,
          mustExist: false,
        });
        if (opened === false) {
          toast(
            "Couldn't open link",
            reportIssueAvailable
              ? {
                  cancel: {
                    label: "Report issue",
                    onClick: () => {
                      const current = useDesktopDialogStore.getState();
                      if (!current.reportIssueAvailable) return;
                      current.openReportIssueWithContext(
                        MARKDOWN_LINK_REPORT_CONTEXT,
                      );
                    },
                  },
                }
              : undefined,
          );
        }
        return;
      }

      linkPolicy?.supersedePendingFileLink();
      // Unconditional: the handler has already prevented the native
      // navigation, so gating on a RunnerHost would make the link a no-op on
      // a surface without one. `openLink` picks its own fallback (and toasts
      // when the bridge is missing).
      void openLink(classified.url, "markdown", event);
    },
    [navigableHref, linkPolicy, openLink, reportIssueAvailable],
  );

  // Native `title` ON PURPOSE - see the eslint exemption for this file. This
  // is not app chrome: it is the link title the DOCUMENT AUTHOR wrote, and
  // `title` is where a Markdown link title belongs. Routing it through the
  // app's tooltip surface would restyle author content as UI and strip the
  // attribute off the rendered anchor.
  const anchorProps = {
    href: navigableHref,
    title,
    "data-single-token":
      /^[!-~]+$/.test(extractText(children).trim()) || undefined,
    onClick: routeLinkClick,
    onAuxClick: onMiddleClick(routeLinkClick),
  };
  const classified =
    navigableHref === undefined ? null : classifyHref(navigableHref);
  if (classified?.kind === "file" && chatFileLinkScope !== null) {
    return (
      <DraggableFileLink
        {...anchorProps}
        className={className}
        link={classified}
        scope={chatFileLinkScope}
      >
        {children}
      </DraggableFileLink>
    );
  }
  const anchor = (
    <a {...anchorProps} href={navigableHref} className={className}>
      {children}
    </a>
  );
  // Only a web link gets the app menu: its choices are about which browser
  // opens it. File links and `mailto:` keep the OS menu. So does a touch
  // device, whose long-press menu already offers open and copy and which a
  // Radix trigger would replace (it disables the native callout outright).
  const webUrl =
    navigableHref === undefined ? null : parseHttpUrl(navigableHref.trim());
  if (webUrl === null || coarsePointer) return anchor;
  return <WebLinkContextMenu url={webUrl.href}>{anchor}</WebLinkContextMenu>;
}

/** A chat's file link, which also drags what it opens to a pane. */
function DraggableFileLink(
  props: ComponentProps<"a"> & {
    readonly link: Extract<ClassifiedHref, { readonly kind: "file" }>;
    readonly scope: ChatFileLinkScope;
  },
) {
  const { link, scope, href, className, children, ...anchorProps } = props;
  const {
    isDraggable,
    setNodeRef,
    listeners,
    isDragging,
    onPointerEnter,
    onPointerLeave,
  } = useFileLinkDragSource(link, scope);
  const grabCursor = isDragging ? "cursor-grabbing" : "cursor-grab";
  return (
    <a
      {...anchorProps}
      ref={setNodeRef}
      {...listeners}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      // Enter opens the link. The root KeyboardSensor's listener would make it
      // start a drag instead.
      onKeyDown={undefined}
      href={href}
      // The browser's own drag of a link would take the pointer from this one.
      draggable={isDraggable ? false : undefined}
      className={cn(className, isDraggable ? grabCursor : null)}
    >
      {children}
    </a>
  );
}
