import {
  runWhenRouterSettled,
  type SettlingRouter,
} from "@/lib/router-settled";

/** Follows an in-flight navigation through any guard redirect. */
export function waitForRouterIdle(router: SettlingRouter): Promise<void> {
  return new Promise((resolve) => {
    runWhenRouterSettled(router, resolve);
  });
}
