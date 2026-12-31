import type { ReactNode } from "react";

/**
 * A plugin row's artwork tile - the provider's OWN icon, or nothing.
 *
 * A fallback glyph would give the plugin an identity it never supplied.
 *
 * `reserveSpace` keeps the text column aligned in a MIXED list - some rows
 * with artwork, some without - by holding the same footprint empty. Rendering
 * nothing at all in that case would ragged-edge the names. The caller decides,
 * because it is a property of the whole list, not of one row.
 *
 * `iconUrl` is a `data:` URI produced by the host, never a filesystem path:
 * desktop CSP allows `data:` in `img-src` but not `file:`, and a path would
 * resolve to nothing against a remote host.
 */
export function ProviderEntryIcon(props: {
  readonly iconUrl: string | null;
  readonly reserveSpace: boolean;
}): ReactNode {
  if (props.iconUrl === null) {
    return props.reserveSpace ? (
      <span aria-hidden className="size-8 shrink-0" />
    ) : null;
  }
  return (
    <img
      src={props.iconUrl}
      alt=""
      aria-hidden
      // `object-contain` over `cover`: these are logos with their own padding
      // and aspect ratios (a 32x32 PNG next to a 1024x1024 one), and cropping
      // to fill would cut the mark. No background tone either - most ship
      // their own, and tinting behind a transparent logo reads as a bug.
      className="size-8 shrink-0 rounded-lg object-contain"
    />
  );
}
