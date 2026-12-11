import { DISK_FULL_SIGN_IN_MESSAGE } from "@traycer-clients/shared/auth/sign-in-storage";
import {
  AUTH_ERROR_DEVICE_DENIED,
  AUTH_ERROR_DEVICE_EXPIRED,
  AUTH_ERROR_DISK_FULL,
  AUTH_ERROR_LAUNCH_FAILED,
  AUTH_ERROR_SIGN_IN_FAILED,
} from "./auth-service";

export function signInAttemptMessage(error: string | null): string | null {
  switch (error) {
    case AUTH_ERROR_DISK_FULL:
      return DISK_FULL_SIGN_IN_MESSAGE;
    case AUTH_ERROR_LAUNCH_FAILED:
      return "Could not start sign-in. Please try again.";
    case AUTH_ERROR_SIGN_IN_FAILED:
      return "Sign-in failed - please try again.";
    case AUTH_ERROR_DEVICE_DENIED:
      return "Request denied - sign in again.";
    case AUTH_ERROR_DEVICE_EXPIRED:
      return "The code expired - start again.";
    default:
      return null;
  }
}
