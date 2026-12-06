import { createContext } from "react";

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
