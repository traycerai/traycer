import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { useSyncExternalStore } from "react";
import type { Look, SharedCommand, SharedEvent } from "./types";

declare global {
  interface Window {
    appPage: {
      options: unknown;
      look: Look;
      receive: (command: SharedCommand, bytes: string | null) => void;
    };
    ReactNativeWebView: { postMessage: (message: string) => void };
  }
}

interface Value<T> {
  readonly get: () => T;
  readonly set: (next: T) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function value<T>(initial: T): Value<T> {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next) => {
      if (Object.is(next, current)) return;
      current = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useValue<T>(source: Value<T>): T {
  return useSyncExternalStore(source.subscribe, source.get);
}

export const visible = value(false);

const listeners = new Set<
  (command: SharedCommand, bytes: string | null) => void
>();

/** The two ways this page talks to the app, in the page's own words. */
export function linkTo<
  Command extends { readonly type: string },
  Event extends { readonly type: string },
>() {
  return {
    post(event: Event | SharedEvent<unknown>): void {
      window.ReactNativeWebView.postMessage(JSON.stringify(event));
    },
    /** Runs `listener` for each command from the app until the returned call. */
    onCommand(
      listener: (
        command: Command | SharedCommand,
        bytes: string | null,
      ) => void,
    ): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const { post, onCommand } = linkTo<SharedCommand, SharedEvent<unknown>>();

window.appPage.receive = (command, bytes) => {
  if (command.type === "visible") visible.set(command.value);
  else if (command.type === "look") paint(command.look);
  for (const listener of listeners) listener(command, bytes);
};

export function paint(look: Look): void {
  const root = document.documentElement;
  root.classList.toggle("dark", look.dark);
  root.style.colorScheme = look.dark ? "dark" : "light";
  for (const [name, color] of Object.entries({
    background: look.background,
    foreground: look.text,
    canvas: look.background,
    "muted-foreground": look.muted,
    popover: look.surface,
    "popover-foreground": look.text,
    border: look.border,
    primary: look.primary,
    "primary-foreground": look.onPrimary,
    info: look.accent,
    destructive: look.error,
  }))
    root.style.setProperty(`--${name}`, color);
}

function decode(base64: string): Uint8Array {
  // The types promise it; WebKit has it only from iOS 18.2.
  if (Uint8Array.fromBase64 !== undefined) return Uint8Array.fromBase64(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1)
    bytes[at] = binary.charCodeAt(at);
  return bytes;
}

let lastStream = 0;

/** A stream the app holds open to the computer on this page's behalf. */
export class PageStream implements IStreamSession {
  private readonly id = ++lastStream;
  private frames: ServerFrameHandler | null = null;
  private status: StatusChangeHandler | null = null;
  private version: SchemaVersion | null = null;
  private readonly stop: () => void;

  constructor(request: unknown) {
    this.stop = onCommand((command, bytes) => {
      if (command.type === "streamStatus" && command.stream === this.id) {
        this.version = command.version;
        this.status?.(
          command.status,
          command.reason,
          command.retryCause,
          command.continuity,
        );
      } else if (command.type === "streamFrame" && command.stream === this.id) {
        this.frames?.(command.frame, bytes === null ? null : decode(bytes));
        if (command.paced)
          requestAnimationFrame(() =>
            post({ type: "frameTaken", stream: this.id }),
          );
      }
    });
    post({ type: "openStream", stream: this.id, request });
  }
  sendClientFrame: IStreamSession["sendClientFrame"] = (frame) => {
    post({ type: "sendFrame", stream: this.id, frame });
  };
  onServerFrame: IStreamSession["onServerFrame"] = (handler) => {
    this.frames = handler;
  };
  onStatusChange: IStreamSession["onStatusChange"] = (handler) => {
    this.status = handler;
  };
  requestReconnect: IStreamSession["requestReconnect"] = () => undefined;
  hasSentOpenRequest: IStreamSession["hasSentOpenRequest"] = () => true;
  getNegotiatedSchemaVersion: IStreamSession["getNegotiatedSchemaVersion"] =
    () => this.version;
  close: IStreamSession["close"] = () => {
    this.stop();
    post({ type: "closeStream", stream: this.id });
  };
}
