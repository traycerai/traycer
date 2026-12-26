/**
 * Side-effect import for the suites that mount the real chat tile to call its
 * bot (`chat-tile-call*.test.tsx`). Import it first, so these stubs and the
 * queued message's are registered before anything imports the tile.
 */
import { vi } from "vitest";
import "./chat-tile-queue-edit-stubs";
import { layout, recorder } from "./chat-tile-call-mock-state";
import type {
  UseVoiceDictation,
  VoiceDictationState,
} from "@/hooks/composer/use-voice-dictation";

vi.mock("@/hooks/composer/use-dictation-availability", () => ({
  useDictationAvailability: () => ({ ready: true, preparing: null }),
}));

vi.mock("@/hooks/composer/use-voice-dictation", async () => {
  const { useState } = await import("react");
  return {
    useVoiceDictation: (): UseVoiceDictation => {
      const [state, setState] = useState<VoiceDictationState>("idle");
      recorder.set = setState;
      const stop = (): void => setState("idle");
      return {
        state,
        sessionOpen: state !== "idle",
        errorMessage: null,
        failureClass: null,
        permissionDenied: false,
        start: () => setState("recording"),
        stop,
        toggle: stop,
        cancel: stop,
        getStream: () => null,
      };
    },
  };
});

// The phone's row reads the theme, which the tile's harness does not provide.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return {
    ...actual,
    useIsMobileViewport: () => layout.phone,
  };
});

vi.mock("@/hooks/ui/use-keyboard-focus-layout", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/ui/use-keyboard-focus-layout")
    >();
  return {
    ...actual,
    useKeyboardFocusLayoutWithin: () => layout.keyboardUp,
  };
});
