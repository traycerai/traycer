import {
  Component,
  Suspense,
  lazy,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { HoldLaunchCover } from "@/lib/launch/launch-cover";
import { appLogger } from "@/lib/logger";
import {
  loadFirstRun,
  loadWhatsNewPage,
} from "@/components/whats-new/load-whats-new-page";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";

const LazyWhatsNewPage = lazy(async () => ({
  default: (await loadWhatsNewPage()).WhatsNewPage,
}));
const LazyFirstRun = lazy(async () => ({
  default: (await loadFirstRun()).FirstRun,
}));

/**
 * A tour that cannot be drawn gives the window back to the app, and the setup
 * that was to be done in it is left to Settings.
 */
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
    const { completedAt, complete } = useOnboardingStore.getState();
    if (completedAt === null) complete();
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/** The What's new tour, filling the surface it is put on. */
export function WhatsNewTour(props: {
  /** Whether this device is set up on the way. */
  readonly setsUp: boolean;
}): ReactNode {
  // The setup is over before the tour is, which goes on as it is.
  const [setsUp] = useState(props.setsUp);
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
        {setsUp ? <LazyFirstRun /> : <LazyWhatsNewPage setup={null} rides />}
      </Suspense>
    </CloseTourOnError>
  );
}
