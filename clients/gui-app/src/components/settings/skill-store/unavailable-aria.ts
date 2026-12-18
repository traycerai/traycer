/**
 * What a control of an opened skill carries while `reason` stops it, beside a
 * tooltip that says the same: `aria-disabled` rather than `disabled`, so it
 * keeps its place in the keyboard's path and the tooltip opens on focus as on
 * hover; and the reason as its description, so a screen reader is told it
 * without first reaching the control.
 *
 * The reason is read once whether or not the tooltip is open. While it is,
 * Radix's `TooltipTrigger` adds the tooltip to the control's
 * `aria-describedby` (and its `Slot` joins any ids the control names
 * itself), so nothing the control passes can keep the tooltip out; a
 * description named by `aria-describedby` is then read in place of
 * `aria-description`, which is why the reason rides there rather than on a
 * hidden element the control names.
 *
 * Spread, never set to `undefined`: Radix gives a menu item that is off for
 * another reason an `aria-disabled` of its own, which an explicit `undefined`
 * would undo.
 */
export function unavailableAria(
  reason: string | null,
):
  | { readonly "aria-disabled": true; readonly "aria-description": string }
  | Record<never, never> {
  return reason === null
    ? {}
    : { "aria-disabled": true, "aria-description": reason };
}
