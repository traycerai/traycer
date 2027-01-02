import { watchAfterLayout } from "@/lib/dom/after-layout";

/**
 * The dock grows upwards. Keep the stop column out of the Workers chip's
 * path so a second press in the same place cannot stop the last worker.
 */
export function keepStopsClearOfChip(list: HTMLElement | null) {
  const dock = list?.closest(
    '[data-testid="chat-lower-dock"], [data-testid="courier-working-line"]',
  );
  const stop = list?.querySelector(
    '[data-testid="agent-stop-all"], [data-testid="courier-workers-stop-all"]',
  );
  if (!list || !dock || !stop) return;

  const section =
    list.dataset.workerList === "working" ? "working" : "activeAgents";
  let inset = 0;
  const measure = () => {
    const chip = dock.querySelector(
      `[data-dock-focus-key="${section}"] button`,
    );
    if (!chip) return null;
    const trigger = chip.getBoundingClientRect();
    const column = stop.getBoundingClientRect();
    // Other chips can already leave enough room on the right. Compare
    // against the column's natural position, before any previous inset.
    const gap = 15;
    const next =
      Math.round(column.left + inset - trigger.right) >= gap
        ? 0
        : Math.max(0, column.right + inset + gap - trigger.left);
    if (next === inset) return null;
    return () => {
      inset = next;
      list.style.setProperty("--worker-stop-inset", `${String(inset)}px`);
    };
  };
  // A resize observer alone leaves the first frame of the opening exposed.
  measure()?.();
  // A sibling arriving can move Workers without resizing the chip itself.
  const pill = dock.querySelector("[data-dock-pill]") ?? dock;
  const watch = watchAfterLayout(
    [pill, stop, ...pill.querySelectorAll("[data-chat-dock-chip]")],
    measure,
  );
  pill.addEventListener("scroll", watch.again, true);
  return () => {
    pill.removeEventListener("scroll", watch.again, true);
    watch.stop();
    list.style.removeProperty("--worker-stop-inset");
  };
}
