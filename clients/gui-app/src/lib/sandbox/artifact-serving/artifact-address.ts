import type { SandboxArtifactBridge } from "@traycer-clients/shared/platform/sandbox-artifacts";

export interface ArtifactAddress {
  readonly mountId: string;
  readonly artifactId: string;
  /** Full decoded path relative to the artifacts tree root. */
  readonly path: string;
}

const ARTIFACT_ID = /^[a-z0-9_-]+$/;
const MOUNT_ID = /^[a-z0-9]+$/;
const ANDROID_HOST_SUFFIX = ".traycer-artifact.invalid";
const MOUNT_PATH_PREFIX = /^\/m\/([a-z0-9]+)(\/.*)?$/;

/** Manifest paths are decoded once, at the URL boundary, never at lookup. */
export function isArtifactPath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 1024 &&
    !path.includes("\\") &&
    !Array.from(path).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    }) &&
    path
      .split("/")
      .every((segment) => segment !== "" && !segment.startsWith("."))
  );
}

interface ArtifactPagesSite {
  readonly scheme: string;
  /** What follows the `*` of the pattern: `.<domain>`, with any port. */
  readonly hostSuffix: string;
}

let pagesSite: ArtifactPagesSite | null = null;

/**
 * Called once by the web app's entry, before the first render, with the
 * address pattern of the separate site its worker serves artifacts from
 * (`https://*.<domain>`), or `null` for a build that has none. The desktop and
 * the mobile shells never call it, so to them no web address is an artifact's.
 */
export function setArtifactPages(pattern: string | null): void {
  if (pattern === null) {
    pagesSite = null;
    return;
  }
  const match = /^(https?):\/\/\*(\.[a-z0-9.-]+(?::\d+)?)$/.exec(pattern);
  if (match === null) throw new Error("Invalid artifact pages pattern");
  pagesSite = { scheme: match[1], hostSuffix: match[2] };
}

export function artifactPagesSite(): ArtifactPagesSite | null {
  return pagesSite;
}

/**
 * On the pages site an artifact has one address per app tab,
 * `artifact-<artifactId>-<16 hex>`: the hex, made by the tab, keeps two tabs
 * from sharing one. A name between two dots holds at most 63 characters.
 */
const PAGES_NAME = /^(?=.{0,63}$)artifact-([a-z0-9_-]+)-[0-9a-f]{16}$/;

function pagesArtifactId(scheme: string, host: string): string | null {
  if (
    pagesSite === null ||
    scheme !== pagesSite.scheme ||
    !host.endsWith(pagesSite.hostSuffix)
  )
    return null;
  const name = host.slice(0, -pagesSite.hostSuffix.length);
  return PAGES_NAME.exec(name)?.[1] ?? null;
}

/** Whether `origin` is this artifact's own address on the pages site. */
export function isOnArtifactPagesSite(
  origin: string,
  artifactId: string,
): boolean {
  const match = /^([a-z]+):\/\/([^/?#]+)$/.exec(origin);
  return match !== null && pagesArtifactId(match[1], match[2]) === artifactId;
}

interface NamedMount {
  readonly artifactId: string;
  readonly mountId: string;
  /** The URL path past anything that names the mount. */
  readonly rawPath: string;
}

/** The mobile shells name the mount in the host: `<artifactId>--<mountId>`. */
function mountInHost(authority: string, rawPath: string): NamedMount | null {
  const delimiter = authority.lastIndexOf("--");
  const artifactId = authority.slice(0, delimiter);
  const mountId = authority.slice(delimiter + 2);
  return delimiter >= 1 &&
    ARTIFACT_ID.test(artifactId) &&
    MOUNT_ID.test(mountId)
    ? { artifactId, mountId, rawPath }
    : null;
}

/**
 * The desktop and the pages site serve one site per artifact, and name the
 * mount in the path as `/m/<mountId>`: a browser gives each site a renderer
 * process, so every frame of an artifact (all of a canvas's boards) shares
 * one.
 */
function mountInPath(artifactId: string, rawPath: string): NamedMount | null {
  const match = MOUNT_PATH_PREFIX.exec(rawPath);
  return !ARTIFACT_ID.test(artifactId) || match === null
    ? null
    : {
        artifactId,
        mountId: match[1],
        rawPath: typeof match[2] === "string" ? match[2] : "/",
      };
}

function namedMount(
  scheme: string,
  host: string,
  rawPath: string,
): NamedMount | null {
  const authority = host.slice("artifact-".length);
  if (scheme === "https" && authority.endsWith(ANDROID_HOST_SUFFIX))
    return mountInHost(
      authority.slice(0, -ANDROID_HOST_SUFFIX.length),
      rawPath,
    );
  const onPagesSite = pagesArtifactId(scheme, host);
  if (onPagesSite !== null) return mountInPath(onPagesSite, rawPath);
  if (scheme === "traycer-artifact") return mountInHost(authority, rawPath);
  if (scheme === "traycer-sandbox")
    return mountInHost(authority, rawPath) ?? mountInPath(authority, rawPath);
  return null;
}

export function parseArtifactAddress(url: string): ArtifactAddress | null {
  // URL() removes literal and encoded dot segments before callers can reject
  // them. Inspect the original path and authority instead.
  const match =
    /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(artifact-[^/?#]+)(\/[^?#]*)?(?:[?#].*)?$/.exec(
      url,
    );
  if (match === null) return null;
  const mount = namedMount(
    match[1],
    match[2],
    typeof match[3] === "string" ? match[3] : "/",
  );
  if (mount === null) return null;
  const { artifactId, mountId, rawPath } = mount;
  let path: string;
  try {
    path = decodeURIComponent(rawPath.slice(1));
  } catch {
    return null;
  }
  if (path === "" || path.endsWith("/")) path += "index.html";
  return isArtifactPath(path) ? { artifactId, mountId, path } : null;
}

export interface ArtifactAddressParts {
  readonly origin: string;
  readonly artifactId: string;
  readonly mountId: string;
  readonly treePath: string;
  readonly path: string;
}

/** An origin that names only the artifact is a site all its mounts share. */
function namesMount(origin: string): boolean {
  return parseArtifactAddress(origin) !== null;
}

/**
 * Whether the shell serves every mount of this artifact from one site. A
 * browser gives a site one renderer process, so the artifact's frames (all of
 * a canvas's boards) then share one, apart from the app's own.
 */
export function artifactMountsShareSite(
  bridge: Pick<SandboxArtifactBridge, "artifactOrigin">,
  artifactId: string,
): boolean {
  // Any mount id will do: the question is whether the origin names one.
  return !namesMount(bridge.artifactOrigin({ artifactId, mountId: "0" }));
}

/**
 * The URL path that names the mount on a served page's site, ahead of the
 * tree path: `/m/<mountId>` on a site the artifact's mounts share, empty
 * where the host names the mount. Past it, a URL path on that site is a path
 * from the tree's root.
 */
export function artifactMountPath(pageUrl: string): string {
  const address = parseArtifactAddress(pageUrl);
  const origin = /^[^:/?#]+:\/\/[^/?#]+/.exec(pageUrl)?.[0];
  return address === null || origin === undefined || namesMount(origin)
    ? ""
    : `/m/${address.mountId}`;
}

/**
 * Keeping the folder in the URL lets the browser resolve parent references.
 * On a site the artifact's mounts share, the mount goes in the path.
 */
export function buildArtifactAddress(address: ArtifactAddressParts): string {
  const { origin, artifactId, mountId, treePath, path } = address;
  const relativePath = path === "" ? "index.html" : path;
  const fullPath =
    treePath === "" ? relativePath : `${treePath}/${relativePath}`;
  const mountPrefix = namesMount(origin) ? "" : `/m/${mountId}`;
  const url = `${origin}${mountPrefix}/${fullPath.split("/").map(encodeURIComponent).join("/")}`;
  const parsed = parseArtifactAddress(url);
  if (
    !/^[^:/?#]+:\/\/[^/?#]+$/.test(origin) ||
    parsed === null ||
    parsed.artifactId !== artifactId ||
    parsed.mountId !== mountId ||
    (treePath !== "" && !isArtifactPath(treePath)) ||
    !isArtifactPath(relativePath) ||
    !isArtifactPath(fullPath)
  ) {
    throw new Error("Invalid artifact address");
  }
  return url;
}

export function newMountId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}
