import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import type { SafeAreaInsets } from "@/lib/safe-area-insets";

/** Room a long list keeps from the window's edges, inside the device insets. */
const EDGE_GUTTER_PX = 8;

export function useListCollisionPadding(): SafeAreaInsets {
  const insets = useSafeAreaCollisionPadding();
  return {
    top: insets.top + EDGE_GUTTER_PX,
    right: insets.right + EDGE_GUTTER_PX,
    bottom: insets.bottom + EDGE_GUTTER_PX,
    left: insets.left + EDGE_GUTTER_PX,
  };
}
