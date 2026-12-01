import { installDesktopUndeliveredSends } from "@/lib/persist/undelivered-sends-port";
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";

/**
 * Imported first by a test file whose stores must load on the desktop: main
 * starts on a new folder and this window's channel is installed before any
 * later import evaluates a store.
 */
export const sendsMain = await UndeliveredSendsTestMain.startDefault();
installDesktopUndeliveredSends(sendsMain.bridgeFor("window-1"));
