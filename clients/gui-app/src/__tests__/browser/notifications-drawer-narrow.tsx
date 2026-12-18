import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { MobileStripFormContext } from "@/components/layout/tabs/mobile-strip-form-context";
import { SideStripNavRows } from "@/components/layout/tabs/side-strip/side-strip-nav-rows";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE SIDE STRIP'S NOTIFICATIONS DRAWER IN A NARROW WINDOW, in real Chrome.
 *
 * The real strip nav rows, in the phone shell's strip form, as the strip's
 * left column draws them: the Notifications row opens the drawer off the
 * strip's right edge, over whatever room the window leaves beside it.
 * `?variant=collapsed` is the 3.75rem rail, `?variant=expanded` the 15rem
 * strip, each in a `relative` column as the drawer's anchor needs. The spec
 * fills the feed through the real store.
 */

useAuthStore.getState().setSignedIn(
  {
    userId: "fixture-user",
    userName: "Ada Lovelace",
    email: "ada@example.com",
    avatarUrl: null,
  },
  { userId: "fixture-user", username: "ada" },
  [],
);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "notifications-drawer-narrow",
  extra: {},
});

const VARIANT =
  new URLSearchParams(window.location.search).get("variant") === "collapsed"
    ? "collapsed"
    : "expanded";

export function Page(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <MobileStripFormContext.Provider
        value={VARIANT === "collapsed" ? "rail" : "expanded"}
      >
        <ColumnEdgeContext.Provider value="left">
          <nav
            className={cn(
              "relative flex h-screen flex-col gap-1 bg-background p-2 text-foreground",
              VARIANT === "collapsed" ? "w-15" : "w-60",
            )}
          >
            <SideStripNavRows variant={VARIANT} />
          </nav>
        </ColumnEdgeContext.Provider>
      </MobileStripFormContext.Provider>
    </FixtureProviders>
  );
}

mountFixturePage(Page);
