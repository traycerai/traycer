/**
 * A count riding the corner of an icon button (which must be `relative`),
 * capped at `9+` so a wide count cannot stretch the button.
 *
 * `aria-hidden`: the button's own label spells the count out, and a screen
 * reader reading a bare digit beside it would say the number twice. Renders
 * nothing at zero, so the button is a plain icon.
 */
export function CornerCountBadge(props: { readonly count: number }) {
  if (props.count <= 0) return null;
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-foreground px-0.5 text-micro leading-none font-semibold text-background ring-1 ring-background"
    >
      {props.count > 9 ? "9+" : String(props.count)}
    </span>
  );
}
