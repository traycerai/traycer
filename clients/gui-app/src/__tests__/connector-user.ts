import userEvent, { type UserEvent } from "@testing-library/user-event";
import { onTestFinished } from "vitest";
import { setMobileApp, setPhoneLayoutOnly, setWebApp } from "@/lib/mobile-app";

export const CONNECTOR_APPS = ["desktop", "phone", "website"] as const;

export function setConnectorApp(app: (typeof CONNECTOR_APPS)[number]): void {
  setWebApp(app === "website");
  setMobileApp(app === "phone");
  setPhoneLayoutOnly(app === "phone");
  onTestFinished(() => {
    setWebApp(false);
    setMobileApp(false);
    setPhoneLayoutOnly(false);
  });
}

// Connector setup clicks need the press and focus sequence, without pointer travel.
export function setupConnectorUser(): UserEvent {
  return userEvent.setup({ delay: null, skipHover: true });
}
