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
import { useIndexArtifactPathSource } from "@/hooks/epic/use-index-artifact-path-source";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import {
  resolveIndexArtifactPath,
  type IndexArtifactPathSource,
} from "@/lib/host/resolve-index-artifact-path";
import {
  artifactMountPath,
  parseArtifactAddress,
} from "@/lib/sandbox/artifact-serving/artifact-address";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import { classifyHref } from "@/markdown/links/classify-href";
import { resolveArtifactRelativeLinkPath } from "@/markdown/links/resolve-artifact-relative-link";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { HtmlArtifactLinkContext } from "./html-artifact-link-context";

/**
 * The entry document of an html or canvas artifact. A link to one names its
 * artifact, so it is spelled as a markdown link to that artifact would be: by
 * the folder's `index.md`, which the resolver reads as the folder itself.
 */
const ENTRY_DOCUMENT = /(^|\/)(?:index\.html|canvas\.json)$/u;

/**
 * A separator the frame and the tree read differently. The frame's URL parser
 * reads a backslash as `/` on an https page (Android) and as part of a name on
 * a `traycer-artifact:` page, and reads `%5C` and `%2F` as part of a name; a
 * tree path is decoded once and split at both. So on Android `\x` is read from
 * the root by the frame and from the page's folder by the tree, and on every
 * page `..%2F..%2Fx` walks up in the tree and not in the frame.
 */
const SEPARATOR_READ_OTHERWISE = /\\|%(?:2f|5c)/iu;

/**
 * Whitespace the frame and the tree read differently. The frame's URL parser
 * drops a tab, LF or CR anywhere and a C0 control or space at either end, and
 * keeps all other whitespace; `classifyHref` trims the ends with
 * `String.prototype.trim` and keeps the rest. So `../si<TAB>bling/` is
 * `a/sibling` to the frame and missing in the tree, and `<NBSP>/x` is a name
 * in the page's folder to the frame and the rooted `/x` in the tree. A C0
 * control anywhere is refused, and so is whitespace other than an ASCII space
 * at either end; both drop ASCII spaces at the ends.
 */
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

/**
 * A URL path on the page's site, read from the tree's root. The desktop's
 * site is shared by the artifact's mounts and spells the page's mount ahead
 * of the tree path (`/m/m1/research/index.html`); a path without it, as a
 * rooted href resolves there, is from the root already, as it is on a site
 * whose host names the mount.
 */
const fromTreeRoot = (urlPath: string, pageUrl: string): string => {
  const mountPath = artifactMountPath(pageUrl);
  return mountPath !== "" &&
    urlPath.startsWith(mountPath) &&
    /^(?:[/?#]|$)/u.test(urlPath.slice(mountPath.length))
    ? urlPath.slice(mountPath.length)
    : urlPath;
};

/**
 * The href a page's link is read by. One that names no origin is read as
 * written, `../` and all. One written out in full on the clicked page's own
 * origin is the rooted href it names: an artifact address carries the
 * artifact in its host and the tree path in its URL path
 * (`traycer-artifact://artifact-a1--m1/research/index.html`, on Android
 * `https://artifact-a1--m1.traycer-artifact.invalid/research/index.html`, on
 * the desktop `traycer-sandbox://artifact-a1/m/m1/research/index.html`), so
 * cutting `protocol//host` and the mount off the href leaves the path from
 * the tree root.
 * The cut is made only where the text begins with exactly the page's own
 * `protocol//host` (or `//host`), then `/`, `?`, `#` or nothing, which ends
 * the authority on every scheme, so the URL parser reads that same origin;
 * any other spelling of this origin, and any other origin, is `null`. The
 * href holds no backslash: the caller refused it.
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

/**
 * The path from the tree root the frame names for a link: its own URL parser
 * reads the href against the page's address, which spells the tree path in
 * its URL path one encoded name per segment, and each segment is decoded once,
 * as the tree reads a name. `null` for another origin, and for a segment that
 * does not decode or that decodes to a separator: the address never spells
 * either, and the artifact server refuses a URL that holds one.
 */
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
 * The place in the artifacts tree a page's link names: a path, and the folder
 * it is read from, or `null` for an href that names no place in this Epic's
 * tree. It is `null` for an href holding a separator or whitespace the frame
 * reads differently, and for one above the tree's root, which is decided from
 * the href as written because the URL parser stops `..` at the root.
 *
 * The last gate, for every route: the place the tree is about to look up must
 * be the place the frame names, or the link opens nothing. The path is read
 * from the href's text by markdown's classifier, which trims, splits off a
 * `:line` suffix and drops a query differently from the frame's URL parser, so
 * `/top ?x=1` (the frame's `/top%20`) or `/release:2026` would otherwise open
 * `top` or `release`.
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

/**
 * The place {@link treeLinkFor} reads from the href as written. A relative
 * href is read from the page's own folder in the tree. A rooted one
 * (`/research/`), or one written out in full on the page's own origin, is read
 * from the tree's root, as the frame's own URL space reads it, and names the
 * same place whichever folder the page is in. An href that names no file, or
 * that markdown would read as an artifact's path on disk
 * (`…/epics/<id>/artifacts/…`), is `null`.
 */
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

/**
 * Gives frames in an open task tab a way to open links within its artifact
 * tree. Indexed destinations follow the task session's serving peer.
 *
 * The wrapper is chosen by the retained session: another component here would
 * remount the frame, and reload its page, each time the index is withheld and
 * given back. A link still opens only through the active one.
 */
export function HtmlArtifactLinks(props: {
  readonly epicId: string;
  readonly viewTabId: string | null;
  /**
   * Where the page is held to be, so its relative links resolve against the
   * folder its artifact is in now: a relative link is opened only while the
   * page holds it, its request ends the first time it doesn't, and its
   * destination is taken only while it still does. A rooted link needs no
   * placement. `null` where the page's place needs no check.
   */
  readonly pagePlacement: PagePlacement | null;
  readonly children: ReactNode;
}): ReactNode {
  const tileHost = use(TabHostContext);
  const epicHandle = useMaybeOpenEpicHandle();
  const source = useIndexArtifactPathSource();
  const onLane = useArtifactIndexDisplaySession() !== null;
  if (props.viewTabId === null || epicHandle === null) return props.children;
  if (onLane) {
    return (
      <IndexedTreeLinks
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
  // A page runs script of its own, so its links reach the artifacts tree and
  // nothing else: no workspace file is raced, as a markdown link's would be,
  // and a path above the tree's root names nothing.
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

/**
 * The artifact a page's link names in the tree, and the placement its
 * lookup is held to: the page's own for a relative link, none for a rooted
 * one, which names the same place whichever folder the page is in. `null`
 * for a link that names no artifact in this Epic's tree.
 */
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

interface IndexedLinkView {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly source: IndexArtifactPathSource | null;
  readonly pagePlacement: PagePlacement | null;
  pending: AbortController | null;
}

function IndexedTreeLinks({
  epicId,
  viewTabId,
  source,
  pagePlacement,
  children,
}: {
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
  const current = useRef<IndexedLinkView | null>(null);

  useLayoutEffect(() => {
    if (!visible) return;
    const view: IndexedLinkView = {
      epicId,
      viewTabId,
      source,
      pagePlacement,
      pending: null,
    };
    current.current = view;
    return () => {
      view.pending?.abort();
      current.current = null;
    };
  }, [epicId, viewTabId, source, pagePlacement, visible]);

  const openPageLink = useCallback(
    (link: SandboxArtifactLink, documentSignal: AbortSignal): void => {
      const view = current.current;
      if (
        documentSignal.aborted ||
        view === null ||
        view.epicId !== epicId ||
        view.viewTabId !== viewTabId ||
        view.source !== source ||
        view.pagePlacement !== pagePlacement
      ) {
        return;
      }
      view.pending?.abort();
      view.pending = null;
      const target = indexedLinkTarget(link, epicId, pagePlacement);
      if (target !== null && source === null) {
        toast("Loading artifacts…");
        return;
      }
      // A relative link from a page no longer where its artifact is would
      // name the wrong place.
      if (
        target === null ||
        source === null ||
        target.placement?.holds() === false ||
        source.session.epicId !== epicId
      ) {
        toast("Couldn't open link");
        return;
      }
      const { layout, placement } = target;

      const request = new AbortController();
      view.pending = request;
      const opened = AbortSignal.any([request.signal, documentSignal]);
      const signal =
        placement === null ? opened : placement.retireOnLoss(opened);
      const path = [...layout.parentSegments, layout.folderName].join("/");
      const settled = resolveIndexArtifactPath(
        queryClient,
        source,
        path,
        signal,
      ).then((result) => {
        if (view.pending === request) view.pending = null;
        if (signal.aborted) return;
        if (result.kind === "superseded") return;
        if (result.kind !== "answer") {
          toast("Couldn't open link");
          return;
        }
        if (!result.isCurrent() || placement?.holds() === false) return;
        if (result.path.result !== "artifact") {
          toast("Couldn't open link");
          return;
        }
        const { artifactId, artifactKind, title } = result.path;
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
            "single",
            "direct_ui",
          ),
          "user",
        );
      });
      // A settled link holds nothing, its watch on the page's placement
      // included.
      void settled.finally(() => request.abort());
    },
    [epicId, viewTabId, source, pagePlacement, queryClient, openTile],
  );

  return (
    <HtmlArtifactLinkContext value={openPageLink}>
      {children}
    </HtmlArtifactLinkContext>
  );
}
