import { expo } from "../../../app.json";
import {
  shippedConfig,
  type ShippedMobileEnvironment,
} from "../../../../mobile/scripts/shipped-config";

/** The one switch between backends. `EXPO_PUBLIC_*` is fixed at build time. */
const target: ShippedMobileEnvironment =
  process.env.EXPO_PUBLIC_TRAYCER_ENVIRONMENT === "production"
    ? "production"
    : "staging";

function configOf(kind: ShippedMobileEnvironment): TraycerMobileBakedConfig {
  return shippedConfig(
    kind,
    { sentryDsn: "", sentryRelease: "", buildCommit: "" },
    "",
  );
}

export const environment: TraycerMobileBakedConfig = {
  ...configOf(target),
  // The approval page shows this as who is asking.
  hostLabel: expo.name,
};

/** The desktop app of an environment, and the address its link codes carry. */
export interface DesktopApp {
  readonly name: string;
  readonly origin: string;
}

function desktopOf(kind: ShippedMobileEnvironment, name: string): DesktopApp {
  return { name, origin: new URL(configOf(kind).signInUrl).origin };
}

const staging = desktopOf("staging", "Traycer Staging");
const production = desktopOf("production", "Traycer");

/** The one this app can be linked to, and the one it can not. */
export const [ownDesktop, otherDesktop] =
  target === "staging" ? [staging, production] : [production, staging];
