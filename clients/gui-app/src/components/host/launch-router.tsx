import {
  RouterProvider,
  useRouterState,
  type AnyRouter,
} from "@tanstack/react-router";
import { PendingLaunch } from "./host-boot-surface";

// The first match is loaded by RouterProvider itself. Keep the router
// mounted throughout, including the commit with no matches yet.
export function LaunchRouter({ router }: { readonly router: AnyRouter }) {
  const starting = useRouterState({
    router,
    select: (state) => state.matches.length === 0 && !state.resolvedLocation,
  });
  return (
    <>
      {starting ? (
        <div className="pointer-events-none fixed inset-0">
          <PendingLaunch target={null} fallback={null} />
        </div>
      ) : null}
      <RouterProvider router={router} />
    </>
  );
}
