import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Sets a wide interface font. The app ships no monospaced face, so one of the
 * machine's stands for it, and this fails where there is none.
 */
export async function setWideMonoFont(): Promise<void> {
  const face = new FontFace(
    "Wide Mono",
    'local("Menlo"), local("Menlo-Regular"), local("DejaVu Sans Mono"), local("Liberation Mono"), local("Courier New")',
  );
  document.fonts.add(await face.load());
  useSettingsStore.getState().setUiFontFamily("Wide Mono");
}
