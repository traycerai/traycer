import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";

/**
 * Whether a finger drives this phone app or website, so opening a chat must not
 * summon the keyboard and pictures travel a phone's road. The desktop app on a
 * touch screen is neither.
 */
export function isPhoneAppOrTouchWebsite(): boolean {
  return isMobileApp() || (isWebApp() && isCoarsePointer());
}
