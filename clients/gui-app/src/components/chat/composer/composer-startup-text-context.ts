import { createContext } from "react";
import type { StartupChatTile } from "@/lib/composer/startup-keys";

/**
 * Text typed while the window was starting, offered to the editor beneath
 * once it is ready. Each chunk goes to this editor once, including words
 * typed while its containing list finishes layout.
 */
export interface ComposerStartupText {
  readonly blocked?: boolean;
  readonly observe?: () => (() => void) | undefined;
  readonly take: (preparing: boolean) => string | null;
}

export const ComposerStartupTextContext =
  createContext<ComposerStartupText | null>(null);

/**
 * The canvas chat tile a composer is rendered in: the only place text typed
 * while the window was starting can be delivered. `null` outside one.
 */
export const ComposerStartupTileContext = createContext<StartupChatTile | null>(
  null,
);
