/**
 * Phone tier (viewport < 28rem): the centered dialog becomes a bottom
 * sheet. Viewport-keyed (`max-[28rem]:`) deliberately - whether the frame is a
 * sheet is a property of the screen, not of the dialog's width. Tailwind emits
 * variant rules after base utilities, so these override the primitive's
 * centered positioning without `!important`. Heights stay dialog-owned.
 * A dialog using these also carries `data-phone-sheet`, which the installed
 * app's dialog width cap leaves full width at this tier
 * (`clients/mobile/src/web/index.native.css`).
 */
export const PHONE_SHEET_CLASSES =
  "max-[28rem]:top-auto max-[28rem]:bottom-0 max-[28rem]:left-0 max-[28rem]:translate-x-0 max-[28rem]:translate-y-0 max-[28rem]:w-safe-dvw max-[28rem]:max-w-none max-[28rem]:rounded-b-none";

/**
 * And for one that is typed into: it stands on the phone's keyboard, and
 * leaves a gap at the top so it still reads as a sheet.
 */
export const TYPED_PHONE_SHEET_CLASSES = `${PHONE_SHEET_CLASSES} max-[28rem]:bottom-(--keyboard-inset) max-[28rem]:max-h-[calc(var(--spacing-safe-dvh)-1.75rem)]`;
