import { useQueryClient } from "@tanstack/react-query";
import {
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { v4 as uuidv4 } from "uuid";
import { toast } from "sonner";
import {
  artifactLinkPathRootAgnostic,
  deriveArtifactPathLayoutRootAgnostic,
  EPIC_ARTIFACT_INDEX_FILENAME,
  type ArtifactPathLayout,
} from "@traycer/protocol/common/artifact-path";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useArtifactTreeOnlyOpener } from "@/components/epic-canvas/renderers/use-artifact-link-opener";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import type { PagePlacement } from "@/hooks/epic/use-index-artifact-content";
import { useReadsThroughIndex } from "@/hooks/epic/use-reads-through-index";
import { useIndexArtifactPathSource } from "@/hooks/epic/use-index-artifact-path-source";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import {
  resolveIndexArtifactPath,
  type IndexArtifactPathSource,
} from "@/lib/host/resolve-index-artifact-path";
import {
  beginPagedLinkClick,
  type PagedLinkClick,
} from "@/lib/links/paged-link-click";
import {
  artifactMountPath,
  parseArtifactAddress,
} from "@/lib/sandbox/artifact-serving/artifact-address";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import { classifyHref } from "@/markdown/links/classify-href";
import { resolveArtifactRelativeLinkPath } from "@/markdown/links/resolve-artifact-relative-link";
import { artifactsAwaitIndex } from "@/lib/registries/artifact-index-seam";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { HtmlArtifactLinkContext } from "./html-artifact-link-context";

// Map entry documents to index.md so markdown resolves the artifact folder.
const ENTRY_DOCUMENT = /(^|\/)(?:index\.html|canvas\.json)$/u;

// URL parsing treats backslashes as separators on Android https pages
// and as name characters on traycer-artifact pages. Encoded slashes and
// backslashes stay in URL segments. The tree decodes once and splits on
// both, so the same href could name a different file or climb directories.
const SEPARATOR_READ_OTHERWISE = /\\|%(?:2f|5c)/iu;

// URL parsing strips tabs, LF and CR anywhere and C0 controls and spaces
// at the ends. Markdown trims broader whitespace but keeps interior tabs.
// Reject C0 anywhere and non-space edge whitespace to prevent path changes.
// eslint-disable-next-line no-control-regex -- the C0 controls the URL parser drops
const WHITESPACE_READ_OTHERWISE = /[\x00-\x1f]|^\s*[^\S ]|[^\S ]\s*$/u;

/** An href that names an origin: a scheme, or a bare `//authority`. */
const NAMES_ORIGIN = /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu;

const parseUrl = (href: string, base: string | URL | undefined): URL | null => {
  try {
    return new URL(href, base);
  } catch {
    return null;
  }
};

// Desktop mounts of one artifact share an origin. Strip the page's exact mount
// prefix when present. Otherwise the path starts at the tree root.
const fromTreeRoot = (urlPath: string, pageUrl: string): string => {
  const mountPath = artifactMountPath(pageUrl);
  return mountPath !== "" &&
    urlPath.startsWith(mountPath) &&
    /^(?:[/?#]|$)/u.test(urlPath.slice(mountPath.length))
    ? urlPath.slice(mountPath.length)
    : urlPath;
};

/**
 * Keep relative hrefs as written, including ../. For an origin, require
 * exactly the page's protocol//host or //host followed by /, ?, # or end
 * of input. Reject other spellings. After removing the desktop mount,
 * the remaining path starts at the tree root. The caller rejects backslashes.
 */
function hrefFromTreeRoot(href: string, pageUrl: string): string | null {
  if (!NAMES_ORIGIN.test(href)) return href;
  const page = parseUrl(pageUrl, undefined);
  if (page === null) return null;
  for (const origin of [`${page.protocol}//${page.host}`, `//${page.host}`]) {
    if (
      !href.startsWith(origin) ||
      !/^(?:[/?#]|$)/u.test(href.slice(origin.length))
    )
      continue;
    const rest = fromTreeRoot(href.slice(origin.length), pageUrl);
    return rest.startsWith("/") ? rest : `/${rest}`;
  }
  return null;
}

const decodeName = (segment: string): string | null => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
};

// Require the frame's protocol and host. Decode each path segment once and
// reject invalid encoding or a decoded separator.
function framePathFor(link: SandboxArtifactLink): string | null {
  const page = parseUrl(link.pageUrl, undefined);
  const target = page === null ? null : parseUrl(link.href, page);
  if (
    page === null ||
    target === null ||
    target.protocol !== page.protocol ||
    target.host !== page.host
  )
    return null;
  const names: string[] = [];
  for (const segment of fromTreeRoot(target.pathname, link.pageUrl).split(
    "/",
  )) {
    const name = decodeName(segment);
    if (name === null || /[\\/]/u.test(name)) return null;
    names.push(name);
  }
  return names
    .join("/")
    .replace(ENTRY_DOCUMENT, `$1${EPIC_ARTIFACT_INDEX_FILENAME}`);
}

/**
 * Check the authored path first because URL resolution clamps .. at root.
 * Independently resolve the frame URL and require the same tree lookup.
 * Markdown trimming, query handling and :line parsing could otherwise
 * turn /top ?x=1 or /release:2026 into a link to top or release.
 */
function treeLinkFor(
  link: SandboxArtifactLink,
  epicId: string,
): {
  readonly path: string;
  readonly folderChain: readonly string[];
  readonly rooted: boolean;
  readonly lookup: string;
} | null {
  if (
    SEPARATOR_READ_OTHERWISE.test(link.href) ||
    WHITESPACE_READ_OTHERWISE.test(link.href)
  )
    return null;
  const target = authoredTreeLinkFor(link);
  if (target === null) return null;
  const lookup = resolveArtifactRelativeLinkPath(
    epicId,
    target.folderChain,
    target.path,
  );
  const framePath = framePathFor(link);
  if (
    lookup === null ||
    framePath === null ||
    lookup !== resolveArtifactRelativeLinkPath(epicId, [], framePath)
  )
    return null;
  return { ...target, lookup };
}

// Resolve relative links from the page's folder and rooted or same-origin
// absolute links from the tree root. Exclude nonfiles and paths recognized as
// on-disk artifact locations.
function authoredTreeLinkFor(link: SandboxArtifactLink): {
  readonly path: string;
  readonly folderChain: readonly string[];
  readonly rooted: boolean;
} | null {
  const href = hrefFromTreeRoot(link.href, link.pageUrl);
  if (href === null) return null;
  // A query or fragment addresses a place inside the target; the tile opens
  // the target itself.
  const end = href.search(/[?#]/u);
  const classified = classifyHref(end === -1 ? href : href.slice(0, end));
  if (classified.kind !== "file") return null;
  const path = classified.path.replace(
    ENTRY_DOCUMENT,
    `$1${EPIC_ARTIFACT_INDEX_FILENAME}`,
  );
  // The frame reads an artifact's path on disk as a path in the tree with
  // `epics/<id>/artifacts` inside it, which the gate would never let match.
  if (artifactLinkPathRootAgnostic(path, null) !== null) return null;
  if (path.startsWith("/")) {
    return { path: path.replace(/^\/+/u, ""), folderChain: [], rooted: true };
  }
  return {
    path,
    folderChain: link.pagePath.split("/").slice(0, -1),
    rooted: false,
  };
}

// Choose the wrapper by how the task is read, not by whether its index can be
// asked now: switching on that would remount and reload the frame. Indexed
// links still require an active session and use its serving peer.
export function HtmlArtifactLinks(props: {
  readonly epicId: string;
  readonly viewTabId: string | null;
  // A relative click expires when the page loses its placement. Rooted
  // links are independent of placement. Pass null when no check is needed.
  readonly pagePlacement: PagePlacement | null;
  readonly children: ReactNode;
}): ReactNode {
  const tileHost = use(TabHostContext);
  const epicHandle = useMaybeOpenEpicHandle();
  const source = useIndexArtifactPathSource();
  const onLane = useReadsThroughIndex();
  if (props.viewTabId === null || epicHandle === null) return props.children;
  if (onLane) {
    return (
      <IndexedTreeLinks
        handle={epicHandle}
        epicId={props.epicId}
        viewTabId={props.viewTabId}
        source={source}
        pagePlacement={props.pagePlacement}
      >
        {props.children}
      </IndexedTreeLinks>
    );
  }
  if (tileHost === null) return props.children;
  return (
    <TreeLinks epicId={props.epicId} viewTabId={props.viewTabId}>
      {props.children}
    </TreeLinks>
  );
}

function TreeLinks(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly children: ReactNode;
}) {
  // Pages can run scripts, so restrict links to the artifact tree. Never
  // race workspace reads or follow a path above the root.
  const openTreePath = useArtifactTreeOnlyOpener({
    epicId: props.epicId,
    viewTabId: props.viewTabId,
  });
  const openPageLink = useCallback(
    (link: SandboxArtifactLink): void => {
      const target = treeLinkFor(link, props.epicId);
      const page = parseArtifactAddress(link.pageUrl);
      if (target === null || page === null) {
        toast("Couldn't open link");
        return;
      }
      openTreePath({ ...target, pageArtifactId: page.artifactId });
    },
    [openTreePath, props.epicId],
  );
  return (
    <HtmlArtifactLinkContext value={openPageLink}>
      {props.children}
    </HtmlArtifactLinkContext>
  );
}

// Only relative targets depend on the page's current folder.
function indexedLinkTarget(
  link: SandboxArtifactLink,
  epicId: string,
  pagePlacement: PagePlacement | null,
): {
  readonly layout: ArtifactPathLayout;
  readonly placement: PagePlacement | null;
} | null {
  const target = treeLinkFor(link, epicId);
  const layout =
    target === null
      ? null
      : deriveArtifactPathLayoutRootAgnostic(target.lookup, epicId);
  if (target === null || layout === null) return null;
  return { layout, placement: target.rooted ? null : pagePlacement };
}

function reportUnopened(): void {
  toast("Couldn't open link");
}

/** The pane a page is shown in, and the last click made there. */
interface IndexedLinkView {
  readonly epicId: string;
  readonly viewTabId: string;
  click: PagedLinkClick | null;
}

function IndexedTreeLinks({
  handle,
  epicId,
  viewTabId,
  source,
  pagePlacement,
  children,
}: {
  readonly handle: OpenEpicStoreHandle;
  readonly epicId: string;
  readonly viewTabId: string;
  /** `null` while the index is withheld. */
  readonly source: IndexArtifactPathSource | null;
  readonly pagePlacement: PagePlacement | null;
  readonly children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const { openTile } = useEpicTileNavigation();
  const visible = use(PaneVisibilityContext);
  const hasIndex = useArtifactIndexDisplaySession() !== null;
  const current = useRef<IndexedLinkView | null>(null);

  useLayoutEffect(() => {
    if (!visible) return;
    const view: IndexedLinkView = { epicId, viewTabId, click: null };
    current.current = view;
    return () => {
      view.click?.drop();
      current.current = null;
    };
  }, [epicId, viewTabId, visible]);

  const openPageLink = useCallback(
    (link: SandboxArtifactLink, documentSignal: AbortSignal): void => {
      const view = current.current;
      if (
        documentSignal.aborted ||
        view === null ||
        view.epicId !== epicId ||
        view.viewTabId !== viewTabId
      ) {
        return;
      }
      view.click?.drop();
      const target = indexedLinkTarget(link, epicId, pagePlacement);
      if (
        target !== null &&
        !hasIndex &&
        artifactsAwaitIndex(handle.store.getState())
      ) {
        toast("Loading artifacts…");
        return;
      }
      const click = beginPagedLinkClick({
        handle,
        session: source?.session ?? null,
        namesOtherTask: false,
        reportFailure: reportUnopened,
      });
      view.click = click;
      documentSignal.addEventListener("abort", click.drop, {
        once: true,
        signal: click.signal,
      });
      if (
        target === null ||
        source === null ||
        source.session.epicId !== epicId
      ) {
        click.settle(reportUnopened);
        return;
      }
      const { layout, placement } = target;
      // A relative link from a page no longer where its artifact is would
      // name the wrong place.
      if (placement !== null) click.requires(placement.holds);
      if (click.signal.aborted) return;

      void resolveIndexArtifactPath(
        queryClient,
        source,
        [...layout.parentSegments, layout.folderName].join("/"),
        click.signal,
      ).then((result) => {
        if (
          result.kind !== "answer" ||
          !result.isCurrent() ||
          result.path.result !== "artifact"
        ) {
          click.settle(reportUnopened);
          return;
        }
        const { artifactId, artifactKind, title } = result.path;
        click.settle(() =>
          openTile(
            tileIntent(
              {
                id: artifactId,
                instanceId: uuidv4(),
                type: artifactKind,
                name: displayTitle(title, artifactKind),
                hostId: result.hostId,
              },
              { tabId: viewTabId },
              "explicit",
              "direct_ui",
            ),
            "user",
          ),
        );
      });
    },
    [
      handle,
      epicId,
      viewTabId,
      source,
      hasIndex,
      pagePlacement,
      queryClient,
      openTile,
    ],
  );

  return (
    <HtmlArtifactLinkContext value={openPageLink}>
      {children}
    </HtmlArtifactLinkContext>
  );
}
