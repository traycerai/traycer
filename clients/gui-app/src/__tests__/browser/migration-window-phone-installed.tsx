import "../../../../mobile/src/web/index.native.css";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";

setMobileApp(true);
setMobileAppPlatform("ios");
setPhoneLayoutOnly(true);
// It draws itself as it loads, and must find the app installed.
void import("./migration-window-phone");
