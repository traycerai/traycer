import { installMockResizeObserver } from "@traycer-clients/gui-app/__tests__/test-resize-observer";

// Shared GUI components read safe-area insets when they mount in jsdom.
if (typeof window !== "undefined") installMockResizeObserver();
