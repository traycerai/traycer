export { TraycerApp, type TraycerAppProps } from "@/traycer-app";
export { initializeWindowLineage } from "@/lib/host/window-lineage";
export {
  isMobileApp,
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
export {
  DESKTOP_RETENTION_PROFILE,
  MOBILE_RETENTION_PROFILE,
  setRetentionProfile,
  type RetentionProfile,
} from "@/stores/replica-memory/retention-profile";
export { setNativeKeyboardState } from "@/lib/native-keyboard";
export {
  setCanvasPageOpener,
  type CanvasPage,
  type ScreenArea,
} from "@/lib/canvas-page";
export { setNativeCompositionEnd } from "@/lib/native-composition";
export {
  followMemoryPressure,
  type MemoryPressureLevel,
} from "@/stores/memory-pressure-store";
export {
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
export {
  installTitleBarOverlayThemeSync,
  type TitleBarOverlaySink,
} from "@/lib/title-bar-overlay-theme";
export { installWindowReloadDirtyPublisher } from "@/lib/windows/window-reload-dirty-publisher";
