import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { mascotLook } from "@/components/whats-new/building/pixels";

const KNOWN: Partial<Record<ProviderId, ChatAppearance>> = {
  "claude-code": mascotLook("sun", "#e08a5f", "none", "none"),
  codex: mascotLook("capsule", "#9eebf2", "antenna", "visor"),
  antigravity: mascotLook("flame", "#6aa7f5", "none", "none"),
  opencode: mascotLook("blob", "#cfd8da", "none", "glasses"),
  cursor: mascotLook("ghost", "#a78bf0", "none", "shades"),
  traycer: mascotLook("cat", "#63c58e", "none", "none"),
};

const SHAPES = ["blob", "cat", "ghost", "capsule", "sun", "flame"];
const COLORS = ["#e3ad55", "#ee7fb6", "#4fc3c8", "#f08a7a", "#b7d36b"];

/** The bot that stands for an agent on the setup's ground floor. */
export function agentLook(providerId: ProviderId): ChatAppearance {
  const known = KNOWN[providerId];
  if (known !== undefined) return known;
  const sum = Array.from(providerId).reduce(
    (total, letter) => total + letter.charCodeAt(0),
    0,
  );
  return mascotLook(
    SHAPES[sum % SHAPES.length],
    COLORS[sum % COLORS.length],
    "none",
    "none",
  );
}
