import type { ExpandedImageState } from "@/components/chat/expanded-image-dialog";

/** What a thumbnail without room for words adds to its accessible name. */
export function imageStateLabel(image: ExpandedImageState): string {
  switch (image.status) {
    case "loading":
      return " (loading image…)";
    case "computer-offline":
      return ` (${image.message})`;
    case "unavailable":
      return " (image unavailable)";
    case "ready":
      return "";
  }
}
