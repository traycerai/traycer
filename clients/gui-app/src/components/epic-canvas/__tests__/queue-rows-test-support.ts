import { onTestFinished } from "vitest";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

/**
 * Sets the queue to Full row for the running test, so its messages are drawn
 * without opening the chip that holds them by default. Call it after any setup
 * that resets the layout store.
 */
export function drawQueueAsRows(): void {
  useLayoutStore.getState().setRegionValues("messageQueue", { size: "full" });
  onTestFinished(() => {
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });
}
