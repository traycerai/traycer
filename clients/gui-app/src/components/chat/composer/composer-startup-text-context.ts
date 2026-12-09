import { createContext } from "react";
import type { StartupChatTile } from "@/lib/composer/startup-keys";

/**
 * Text typed while the window was starting, offered to the editor beneath
 * once it is ready (`lib/composer/startup-keys.ts`). `take` answers at most
 * once with text; `null` means there is nothing for this editor.
 */
export interface ComposerStartupText {
  readonly take: () => string | null;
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
