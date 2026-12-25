import * as Clipboard from "expo-clipboard";

export interface ClipboardImage {
  readonly base64: string;
  readonly mediaType: "image/png";
  readonly width: number;
  readonly height: number;
}

export async function copyText(text: string): Promise<void> {
  if (!(await Clipboard.setStringAsync(text))) {
    throw new Error("Couldn’t copy. Try again.");
  }
}

/** iOS asks the person before it hands over text another app copied. */
export function readText(): Promise<string> {
  return Clipboard.getStringAsync();
}

/** Whether there is an image to paste. Never raises the system's question. */
export function hasImage(): Promise<boolean> {
  return Clipboard.hasImageAsync();
}

export async function readImage(): Promise<ClipboardImage | null> {
  const image = await Clipboard.getImageAsync({ format: "png" });
  if (image === null) return null;
  return {
    base64: image.data.slice(image.data.indexOf(",") + 1),
    mediaType: "image/png",
    width: image.size.width,
    height: image.size.height,
  };
}
