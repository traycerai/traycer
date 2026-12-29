import {
  createContext,
  use,
  useCallback,
  useLayoutEffect,
  useRef,
} from "react";
import { toast } from "sonner";
import { useArtifactExpansion } from "@/components/artifacts/artifact-expanded-context";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import { hasFullscreenClaim } from "@/lib/sandbox/overlay-owner";

/**
 * Opens what an html artifact page links to elsewhere in the artifacts tree.
 * `null` on a surface with no tree to resolve against or no tab to open a tile
 * in. `beforeOpenTile` runs immediately before the destination tile opens and
 * returns whether to proceed: it collapses the originating frame's own raised
 * surface when expanded, and returns `false` if a different artifact surface
 * currently holds fullscreen so a late lookup cannot replace the tile beneath
 * another raised modal.
 *
 * Kept apart from `HtmlArtifactLinks` so that file exports only the component,
 * which Vite's react-refresh needs to hot-reload it.
 */
export type HtmlArtifactLinkOpener = (
  link: SandboxArtifactLink,
  documentSignal: AbortSignal,
  beforeOpenTile: () => boolean,
) => void;

export const HtmlArtifactLinkContext =
  createContext<HtmlArtifactLinkOpener | null>(null);

/** A surface that cannot open the link still answers the click. */
const linkUnopenable = (): void => {
  toast("Couldn't open link");
};

/** How a frame opens its page's link out of the artifact, on any surface. */
export function useHtmlArtifactLinkOpener(): (
  link: SandboxArtifactLink,
  documentSignal: AbortSignal,
) => void {
  const opener = use(HtmlArtifactLinkContext);
  const expansion = useArtifactExpansion();
  const expansionRef = useRef(expansion);
  useLayoutEffect(() => {
    expansionRef.current = expansion;
    return () => {
      expansionRef.current = null;
    };
  }, [expansion]);
  const prepareForTileOpen = useCallback((): boolean => {
    // The frame's own raise comes down first, synchronously releasing its
    // claim. Any claim still held - another artifact, or an app in full
    // screen - is something the reader moved on to, so the link stands down.
    const current = expansionRef.current;
    if (current?.expanded) current.collapse();
    return !hasFullscreenClaim();
  }, []);
  return useCallback(
    (link: SandboxArtifactLink, documentSignal: AbortSignal): void => {
      if (opener === null) {
        linkUnopenable();
        return;
      }
      opener(link, documentSignal, prepareForTileOpen);
    },
    [opener, prepareForTileOpen],
  );
}
