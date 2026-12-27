import {
  Component,
  Suspense,
  lazy,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { HoldLaunchCover } from "@/lib/launch/launch-cover";
import { appLogger } from "@/lib/logger";
import { loadWhatsNewPage } from "@/components/whats-new/load-whats-new-page";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";

const LazyWhatsNewPage = lazy(async () => ({
  default: (await loadWhatsNewPage()).WhatsNewPage,
}));

/** A tour that cannot be drawn gives the window back to the app. */
class CloseTourOnError extends Component<
  { readonly children: ReactNode },
  { readonly failed: boolean }
> {
  constructor(props: { readonly children: ReactNode }) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): { readonly failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    appLogger.error(
      "[whats-new] tour failed",
      { componentStack: info.componentStack ?? null },
      error,
    );
    useWhatsNewStore.getState().close();
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/** The What's new tour, filling the surface it is put on. */
export function WhatsNewTour(): ReactNode {
  return (
    <CloseTourOnError>
      <Suspense
        fallback={
          <>
            <HoldLaunchCover />
            <div className="h-full bg-background" aria-busy />
          </>
        }
      >
        <LazyWhatsNewPage />
      </Suspense>
    </CloseTourOnError>
  );
}
