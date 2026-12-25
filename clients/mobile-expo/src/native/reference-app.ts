/** Tells the shared `@/…` modules which app they run in. */
import { Platform } from "react-native";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import {
  MOBILE_RETENTION_PROFILE,
  setRetentionProfile,
} from "@/stores/replica-memory/retention-profile";

setMobileApp(true);
setPhoneLayoutOnly(true);
setMobileAppPlatform(Platform.OS === "ios" ? "ios" : "android");
setRetentionProfile(MOBILE_RETENTION_PROFILE);
