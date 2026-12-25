import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "@traycer/protocol/host-transport/stream-session";

export interface Look {
  readonly dark: boolean;
  readonly background: string;
  readonly text: string;
  readonly muted: string;
  readonly fill: string;
  readonly surface: string;
  readonly border: string;
  readonly primary: string;
  readonly onPrimary: string;
  readonly accent: string;
  readonly error: string;
}

/** App to page, on every page. */
export type SharedCommand =
  | { readonly type: "visible"; readonly value: boolean }
  | { readonly type: "look"; readonly look: Look }
  | {
      readonly type: "streamStatus";
      readonly stream: number;
      readonly status: StreamConnectionStatus;
      readonly reason: StreamCloseReason | null;
      readonly retryCause: FatalErrorDetails | null;
      readonly continuity: StreamContinuity;
      readonly version: SchemaVersion | null;
    }
  | {
      readonly type: "streamFrame";
      readonly stream: number;
      readonly frame: StreamFrameEnvelope;
      /** The next one waits until the page says it has taken this one. */
      readonly paced: boolean;
    };

/** Page to app, on every page. `Request` is what the page's stream opens with. */
export type SharedEvent<Request> =
  | { readonly type: "ready" }
  | {
      readonly type: "openStream";
      readonly stream: number;
      readonly request: Request;
    }
  | {
      readonly type: "sendFrame";
      readonly stream: number;
      readonly frame: StreamFrameEnvelope;
    }
  | { readonly type: "frameTaken"; readonly stream: number }
  | { readonly type: "closeStream"; readonly stream: number }
  | { readonly type: "failed"; readonly message: string };
