import type { SimulatorOrientation } from "@traycer/protocol/host/simulator/actions";
import type { SimulatorPlatform } from "@traycer/protocol/host/simulator/schemas";
import type { SimulatorHardwareButton } from "@traycer/protocol/host/simulator/stream-contracts";
import type { MobileAppPlatform } from "@/lib/mobile-app";
import type { SharedCommand } from "../../page/types";

export interface PageOptions {
  readonly epicId: string;
  readonly hostId: string;
  readonly simulatorId: string;
  readonly platform: SimulatorPlatform;
  readonly name: string;
  /** The phone's own system, which decides the video it is sent. */
  readonly appPlatform: MobileAppPlatform;
}

/** What `simulator.stream` opens with. */
export interface StreamRequest {
  readonly epicId: string;
  readonly simulatorId: string;
}

export interface SurfaceFacts {
  /** The computer takes touches and buttons. */
  readonly input: boolean;
  readonly orientation: SimulatorOrientation;
}

/** App to page. */
export type Command =
  | SharedCommand
  | { readonly type: "button"; readonly button: SimulatorHardwareButton }
  | { readonly type: "rotate" }
  | { readonly type: "restart" };

/** Page to app. */
export type PageEvent =
  | { readonly type: "facts"; readonly facts: SurfaceFacts }
  /** The person asked for the stopped picture back. */
  | { readonly type: "reconnect" };
