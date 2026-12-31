/**
 * Below the `md` viewport breakpoint, including narrow desktop windows, protect
 * the label from shrinking to a sliver. Flex line breaking considers the
 * label’s 70% minimum before shrinking. Wide controls wrap below it while small
 * switches can stay alongside. Only `flex-wrap` also applies at larger widths.
 */
export const SETTINGS_ROW_STACK = {
  container: "flex-wrap max-md:gap-y-3",
  label: "max-md:min-w-[70%]",
  control: "max-md:shrink-0",
  /**
   * Let fields and pickers fill the wrapped line. Apply this to the row’s flex
   * item beside `control`. A percentage one level down resolves against an
   * auto-sized wrapper and can shrink to the content.
   */
  controlLine: "max-md:w-full",
} as const;
