import type { ComponentProps, ReactNode } from "react";

/**
 * A row's "…" where the row's own long press opens its menu: the same trigger,
 * in the row, with nothing to see. A screen reader still finds it by name
 * beside the row and a keyboard still tabs to it. It takes no pointer, so every
 * tap is the row's, and opens from a key or from a click sent straight to it,
 * as assistive technology sends one. It is the row's height, at its end: the
 * menu hangs from it, so from the row.
 *
 * `ring` lets the row draw the trigger's focus (`useUndrawnRowMenuTrigger`).
 */
export function UndrawnRowMenuTrigger(
  props: Omit<ComponentProps<"button">, "className" | "type" | "children"> & {
    readonly ring: boolean;
  },
): ReactNode {
  const { ring, ...rest } = props;
  return (
    <button
      type="button"
      {...rest}
      data-row-press-trigger={ring ? "ring" : "no-ring"}
      className="pointer-events-none absolute inset-y-0 right-0 w-px outline-none"
    />
  );
}
