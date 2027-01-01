import { isDiskFullError } from "@traycer/protocol/config/disk-full";

export const AUTH_ERROR_DISK_FULL = "sign-in-disk-full";
export const DISK_FULL_SIGN_IN_TITLE = "Your disk is full.";
export const DISK_FULL_SIGN_IN_BODY =
  "Traycer could not save your sign-in. Free up some space to stay signed in.";
export const DISK_FULL_SIGN_IN_MESSAGE = `${DISK_FULL_SIGN_IN_TITLE} ${DISK_FULL_SIGN_IN_BODY}`;

export function isDiskFullSignInError(error: unknown): boolean {
  return (
    isDiskFullError(error) ||
    (error instanceof Error && error.message === AUTH_ERROR_DISK_FULL)
  );
}
