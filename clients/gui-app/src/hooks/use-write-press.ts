import { useCallback } from "react";
import { useSaveNotice } from "@/hooks/environment/use-save-notice";
import { pressSignIn, type PressSignIn } from "@/lib/auth/press-sign-in";
import {
  SettingsSaveSignInEndedError,
  type SaveNotice,
} from "@/lib/environment/settings-save-follow";
import { useHostBinding } from "@/lib/host/runtime";

/** The sign-in a write was pressed on, and where its refusal may be said. */
export interface WritePress {
  /**
   * Null with no sign-in service in the app, or for a press made signed out:
   * that press has no sign-in to end, and goes out as it was pressed.
   */
  readonly signIn: PressSignIn | null;
  readonly notice: SaveNotice;
}

/** Takes a write's sign-in at its press, before TanStack can hold it. */
export function useWritePress(): () => WritePress {
  const auth = useHostBinding()?.auth ?? null;
  const notice = useSaveNotice();
  return useCallback(
    () => ({
      signIn:
        auth === null || auth.chosenSignIn().userId === null
          ? null
          : pressSignIn(auth),
      notice: notice(),
    }),
    [auth, notice],
  );
}

function writePressEnded(press: WritePress): boolean {
  return press.signIn !== null && !press.signIn.isCurrent();
}

/**
 * Sent only while the press's sign-in is current. Checked with no await
 * before `send` takes its credential: a host request holds the context it
 * takes to its end and aborts once that sign-in ends, and a service call reads
 * its bearer before its first await. So a write pressed on one sign-in never
 * goes out on another.
 */
export function sendOnPress<T>(
  press: WritePress,
  method: string,
  pageText: string | null,
  send: () => Promise<T>,
): Promise<T> {
  return writePressEnded(press)
    ? Promise.reject(
        new SettingsSaveSignInEndedError(method, press.notice, pageText),
      )
    : send();
}

/**
 * A write that failed, sent or not, once its press's sign-in ended fails as
 * that press: the caller's own fallback (`toastFromHostError`), said only
 * where the press's notice shows. A write that succeeded stays a success.
 */
export function failedOnPress<T>(
  press: WritePress,
  method: string,
  pageText: string | null,
  run: () => Promise<T>,
): Promise<T> {
  return run().catch((error: unknown) => {
    if (
      !(error instanceof SettingsSaveSignInEndedError) &&
      writePressEnded(press)
    )
      throw new SettingsSaveSignInEndedError(method, press.notice, pageText);
    throw error;
  });
}

/**
 * A service write on its press's sign-in: `run` reads its bearer before its
 * first await ({@link sendOnPress}), and fails as that press once the
 * sign-in has ended ({@link failedOnPress}), in `pageText`: the surface's
 * own words for a failure, for a surface that shows the error's message.
 */
export function onWritePress<T>(
  press: WritePress,
  method: string,
  pageText: string | null,
  run: () => Promise<T>,
): Promise<T> {
  return failedOnPress(press, method, pageText, () =>
    sendOnPress(press, method, pageText, run),
  );
}
