import {
  RouterProvider,
  useRouterState,
  type AnyRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

/**
 * The router loads its first match only once mounted, and draws nothing until
 * then. The launch surface stays up for that gap and gives way to the whole
 * app: the logo never shares the window with the tabs and panels.
 */
export function LaunchRouter(props: {
  readonly router: AnyRouter;
  readonly launchSurface: ReactNode;
}) {
  const { router, launchSurface } = props;
  const starting = useRouterState({
    router,
    select: (state) => state.matches.length === 0 && !state.resolvedLocation,
  });
  return (
    <>
      {starting ? launchSurface : null}
      <RouterProvider router={router} />
    </>
  );
}
