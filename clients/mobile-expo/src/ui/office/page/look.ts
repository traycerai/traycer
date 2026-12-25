import type { Look } from "../../tools/page/types";
import { value } from "../../tools/page/host";
import { onCommand } from "./facts";

/** The app's colours, counted because the canvas repaints when they change. */
export const look = value<{
  readonly dark: boolean;
  readonly revision: number;
}>({ dark: window.appPage.look.dark, revision: 0 });

function paintSurfaces({ fill, surface }: Look): void {
  const { style } = document.documentElement;
  style.setProperty("--fill", fill);
  style.setProperty("--surface", surface);
}
paintSurfaces(window.appPage.look);

onCommand((command) => {
  if (command.type !== "look") return;
  paintSurfaces(command.look);
  look.set({ dark: command.look.dark, revision: look.get().revision + 1 });
});
