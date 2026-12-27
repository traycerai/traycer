import { createRootRouteWithContext, redirect } from "@tanstack/react-router";
import type { AppRouterContext } from "@/router";
import { RootRouteErrorComponent } from "@/components/errors/route-error-component";
import { isRetiredRouteHref } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { RootComponent } from "./root-route-components";

export const Route = createRootRouteWithContext<AppRouterContext>()({
  validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
  // A restored or typed `/bot` address matches no route. `/` resolves to what
  // this window shows: its most recent surviving task, otherwise the start page.
  beforeLoad: ({ location }) => {
    if (isRetiredRouteHref(location.pathname)) {
      redirect({ to: "/", replace: true, throw: true });
    }
  },
  component: RootComponent,
  errorComponent: RootRouteErrorComponent,
});
