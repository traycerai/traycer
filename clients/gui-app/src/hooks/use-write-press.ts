import { useCallback } from "react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  isTargetAnswer,
  markMayHaveReachedHost,
  markNeverSent,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { useSaveNotice } from "@/hooks/environment/use-save-notice";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import type { DraftBlobClient } from "@/lib/drafts/draft-blob-transport";
import { pressSignIn, type PressSignIn } from "@/lib/auth/press-sign-in";
import {
  SettingsSaveSignInEndedError,
  type PendingSettingsSave,
  type SaveNotice,
} from "@/lib/environment/settings-save-follow";
import { useHostBinding } from "@/lib/host/runtime";

/** The sign-in a write was pressed on, and where its refusal may be said. */
export interface WritePress {
  /**
   * Null with no sign-in service in the app. A press made signed out keeps
   * that state too: a sign-in made after it ends it, so it never goes out on
   * an account that did not press it.
   */
  readonly signIn: PressSignIn | null;
  readonly notice: SaveNotice;
  readonly legs: PressLegs;
}

/**
 * Whether any leg of a press may have left: each send handed to the
 * transport, less those whose failure shows they never left
 * (`hostWriteFailureOutcome`), such as a request the transport cancelled
 * before sending it. A press can send again after an answer, so this is the
 * press's, not its last leg's.
 */
export class PressLegs {
  private sent = 0;

  mayHaveSent(): boolean {
    return this.sent > 0;
  }

  /** Calls `leg` with no await first, so its credential is the one checked. */
  send<T>(leg: () => Promise<T>): Promise<T> {
    this.sent += 1;
    const unsent = (error: unknown): never => {
      if (
        error instanceof HostRpcError &&
        hostWriteFailureOutcome(error, null) === "not-sent"
      )
        this.sent -= 1;
      throw error;
    };
    return leg().catch(unsent);
  }
}

/** Takes a write's sign-in at its press, before TanStack can hold it. */
export function useWritePress(): () => WritePress {
  const auth = useHostBinding()?.auth ?? null;
  const notice = useSaveNotice();
  return useCallback(
    () => ({
      signIn: auth === null ? null : pressSignIn(auth),
      notice: notice(),
      legs: new PressLegs(),
    }),
    [auth, notice],
  );
}

/** Whether the press's sign-in has ended, so none of its legs may go out. */
export function writePressEnded(press: WritePress): boolean {
  return press.signIn !== null && !press.signIn.isCurrent();
}

/**
 * Whether a press may still be told its outcome: while its sign-in holds, and
 * once that ended, only where its notice shows.
 */
export function writePressTold(press: WritePress): boolean {
  return !writePressEnded(press) || press.notice.shows();
}

/**
 * A press's failure once its sign-in ended, marked for what the press sent:
 * never sent when none of its legs left, the host's own answer when that is
 * what the last leg got, and may have reached the host otherwise. Its message
 * is `pageText`, the surface's own words for a failure, where the surface
 * shows the error's message; null where it says its own fallback.
 */
export function pressEndedError(
  press: WritePress,
  method: string,
  pageText: string | null,
  failure: unknown,
): SettingsSaveSignInEndedError {
  const answer =
    failure instanceof HostRpcError && isTargetAnswer(failure) ? failure : null;
  const ended = new SettingsSaveSignInEndedError(
    method,
    press.notice,
    pageText,
    answer,
  );
  if (!press.legs.mayHaveSent()) markNeverSent(ended);
  else if (answer === null) markMayHaveReachedHost(ended);
  return ended;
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
    ? Promise.reject(pressEndedError(press, method, pageText, null))
    : press.legs.send(send);
}

/** A save the service takes is one of the press's legs. */
export function pendingOnPress(
  press: WritePress,
  pending: PendingSettingsSave,
): PendingSettingsSave {
  if (pending.kind !== "service") return pending;
  return { kind: "service", write: () => press.legs.send(pending.write) };
}

/** Uploads a press's images as its own legs, each sent only while it is current. */
export function blobClientOnPress(
  press: WritePress,
  client: DraftBlobClient,
): DraftBlobClient {
  return {
    request: (method, params) =>
      sendOnPress(press, method, null, () => client.request(method, params)),
    requestWithOptions: (method, params, options) =>
      sendOnPress(press, method, null, () =>
        client.requestWithOptions(method, params, options),
      ),
  };
}

/**
 * A write that failed, sent or not, once its press's sign-in ended fails as
 * that press: the caller's own fallback (`toastFromHostError`), said only
 * where the press's notice shows, and judged by what the press sent. A write
 * that succeeded stays a success.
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
      throw pressEndedError(press, method, pageText, error);
    throw error;
  });
}

/**
 * One leg on its press: `run` is sent only while the press's sign-in is
 * current ({@link sendOnPress}), and a failure once it ended is that press's
 * ({@link failedOnPress}), in `pageText`.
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
