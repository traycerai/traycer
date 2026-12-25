import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";

const ENTRY_DOCUMENT = /(^|\/)(?:index\.html|canvas\.json)$/u;
/** The page and the artifact tree read these differently. */
const SEPARATOR_READ_OTHERWISE = /\\|%(?:2f|5c)/iu;
const WHITESPACE_READ_OTHERWISE = /\p{Cc}|^\s*[^\S ]|[^\S ]\s*$/u;

function url(href: string, base: string | undefined): URL | null {
  try {
    return new URL(href, base);
  } catch {
    return null;
  }
}

/** Whether `..` leaves the tree's root, where a browser would stop it. */
function leavesTree(href: string, pagePath: string): boolean {
  const path = href.replace(/[?#].*$/su, "");
  let depth = path.startsWith("/") ? 0 : pagePath.split("/").length - 1;
  for (const segment of path.split("/")) {
    const name = segment.replace(/%2e/giu, ".");
    if (name === "..") depth -= 1;
    else if (name !== "" && name !== ".") depth += 1;
    if (depth < 0) return true;
  }
  return false;
}

/**
 * The folder in the task's artifacts that a page's link names, or `null` when
 * it names none. A link to an artifact's entry document names its folder.
 */
export function linkedFolder(link: SandboxArtifactLink): string | null {
  const { href } = link;
  if (
    SEPARATOR_READ_OTHERWISE.test(href) ||
    WHITESPACE_READ_OTHERWISE.test(href)
  )
    return null;
  const page = url(link.pageUrl, undefined);
  const target = page === null ? null : url(href, link.pageUrl);
  if (
    page === null ||
    target === null ||
    target.protocol !== page.protocol ||
    target.host !== page.host
  )
    return null;
  const written = /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(href)
    ? target.pathname
    : href.trim();
  if (leavesTree(written, link.pagePath)) return null;
  try {
    const names = target.pathname.split("/").map(decodeURIComponent);
    if (names.some((name) => /[\\/]/u.test(name))) return null;
    const path = names
      .filter((name) => name !== "")
      .join("/")
      .replace(ENTRY_DOCUMENT, "");
    return path === "" ? null : path;
  } catch {
    return null;
  }
}
