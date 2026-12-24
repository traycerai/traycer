import { createFileRoute, redirect } from "@tanstack/react-router";
import { retiredLayoutState } from "@/lib/settings-sections";

/**
 * Legacy redirect: the Layout page is now the Layout tab of Appearance &
 * layout. A remembered path or a deep link opens it on Layout presets.
 */
export const Route = createFileRoute("/settings/layout")({
  beforeLoad: () => {
    redirect({
      throw: true,
      to: "/settings/appearance",
      replace: true,
      state: retiredLayoutState(),
    });
  },
});
