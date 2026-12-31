/**
 * The app header's height, and the offset that puts a layer directly below it.
 *
 * A LEAF module on purpose: the pre-app boot surfaces need this number and
 * they mount in trees that cannot import the header itself (the runtime
 * fallback draws before the router exists; the window narrator's startup layer
 * mounts at the app root and its suites do not carry the header's provider
 * stack). Two of them use it to reserve the header's slot so the boot mark
 * centres in the SAME box before, during and after the header is on screen -
 * a launch crosses several boot surfaces, and a mark that centred once against
 * the whole viewport and once against the area under a 40px header moved 20px
 * at each hand-off.
 *
 * The literals MUST agree; they are separate because Tailwind resolves
 * class names statically and `top-` and `h-` cannot share one token, and a
 * library that takes its geometry as a CSS value (the toaster's `offset`)
 * cannot take a class at all.
 */
export const APP_HEADER_HEIGHT_CLASS = "h-10";
export const BELOW_APP_HEADER_TOP_CLASS = "top-10";
export const APP_HEADER_HEIGHT = "2.5rem";
