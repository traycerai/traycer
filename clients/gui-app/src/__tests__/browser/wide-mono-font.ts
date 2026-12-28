import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Sets a wide interface font. The app ships no monospaced face, so one of the
 * machine's stands for it, and this fails where there is none. `sizeAdjust` is
 * its size against that of the text, as a percentage.
 */
export async function setWideMonoFont(sizeAdjust: string): Promise<void> {
  const style = document.createElement("style");
  style.textContent = `@font-face {
    font-family: "Wide Mono";
    src: local("Menlo"), local("Menlo-Regular"), local("DejaVu Sans Mono"), local("Liberation Mono"), local("Courier New");
    size-adjust: ${sizeAdjust};
  }`;
  document.head.append(style);
  await document.fonts.load('1rem "Wide Mono"');
  useSettingsStore.getState().setUiFontFamily("Wide Mono");
}
