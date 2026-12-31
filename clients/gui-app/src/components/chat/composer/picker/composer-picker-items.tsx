import { memo } from "react";
import {
  useComposerPickerItems,
  type UseComposerPickerItemsParams,
} from "./use-composer-picker-items";

/**
 * Feeds the composer's picker, as `useComposerPickerItems` does, from a
 * component that draws nothing: the composer redraws far more often than what
 * the picker reads from it changes.
 */
export const ComposerPickerItems = memo(function ComposerPickerItems(
  props: UseComposerPickerItemsParams,
): null {
  useComposerPickerItems(props);
  return null;
});
