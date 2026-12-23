import { createContext, use } from "react";

/**
 * The primary-focus registry `surfaceId` shared between a composer's editor
 * and the toolbar pickers inside the same `<ComposerArea>`. `null` outside a
 * composer area (standalone pickers or editors with their own fallback id).
 */
export const ComposerFocusSurfaceContext = createContext<string | null>(null);

export function useComposerFocusSurfaceId(): string | null {
  return use(ComposerFocusSurfaceContext);
}
