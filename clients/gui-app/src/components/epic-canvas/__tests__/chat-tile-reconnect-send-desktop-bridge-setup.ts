import { rm } from "node:fs/promises";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "@/lib/persist/__tests__/desktop-draft-window";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import type { LandingSendsRequest } from "@traycer-clients/shared/landing-send-operations";

const ACCOUNT_ID = "owner-1";
const ACCOUNT_EMAIL = "owner-1@example.test";
const WINDOW_ID = "chat-reconnect-window";

export const desktopSession = new DesktopStateTestAuthSession();
export const desktopMain =
  await DesktopStateTestMain.createWithSession(desktopSession);
export const landingMain = await LandingSendsTestMain.attachWithDraftAccount(
  desktopMain.service,
  desktopMain.directory,
  new ManualSendsClock(),
  desktopSession,
);

await launchDesktopDraftWindow(desktopMain, WINDOW_ID, null);
export const { landingSends } = landingMain.openWindow(WINDOW_ID);
export const landingRequests: LandingSendsRequest[] = [];
const port = await import("@/lib/persist/landing-sends-port");
port.installDesktopLandingSends({
  call: (request) => {
    landingRequests.push(request);
    return landingSends.call(request);
  },
  onRetirementsChange: (handler) => landingSends.onRetirementsChange(handler),
  onChange: (handler) => landingSends.onChange(handler),
});

desktopMain.setSignedIn(ACCOUNT_ID, ACCOUNT_EMAIL);
const { useAuthStore } = await import("@/stores/auth/auth-store");
useAuthStore.getState().setSignedIn(
  {
    userId: ACCOUNT_ID,
    userName: ACCOUNT_ID,
    email: ACCOUNT_EMAIL,
  },
  { userId: ACCOUNT_ID, username: ACCOUNT_ID },
  [],
);

export async function closeReconnectDesktopBridge(): Promise<void> {
  await landingMain.close();
  await desktopMain.quit();
  await rm(landingMain.directory, { recursive: true, force: true });
}
