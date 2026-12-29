import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { act, StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WhatsNewTour } from "@/components/whats-new/whats-new-tour";
import { WhatsNewWait } from "@/components/whats-new/whats-new-wait";
import {
  HoldLaunchCover,
  LaunchCoverExit,
  useHoldLaunchCover,
  useLaunchCoverUp,
} from "@/lib/launch/launch-cover";
import { createAppQueryClient } from "@/lib/query-client";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({ claimWhatsNew: vi.fn() }),
}));
vi.mock("@/components/whats-new/load-whats-new-page", () => ({
  loadWhatsNewPage: () => new Promise(() => undefined),
  loadFirstRun: () => new Promise(() => undefined),
}));

/** The cover's own animations, and those of the pieces inside it. */
interface CoverAnimations {
  readonly finish: () => void;
}

function BootSurface(): null {
  useHoldLaunchCover("boot");
  return null;
}

function HiddenProbe(): ReactNode {
  return <output>{useLaunchCoverUp() ? "hidden" : "seen"}</output>;
}

/**
 * A cover whose running animations end when the test says so. As in a browser,
 * the pieces' animations are listed only when the whole subtree is asked for.
 */
function addCover(): { cover: HTMLElement; animations: CoverAnimations } {
  const cover = document.createElement("div");
  cover.id = "launch-cover";
  document.body.append(cover);
  let finish = (): void => undefined;
  let running: Promise<void> | null = null;
  const start = (): Promise<void> => {
    running ??= new Promise<void>((resolve) => {
      finish = resolve;
    });
    return running;
  };
  Object.defineProperty(cover, "getAnimations", {
    value: (options: GetAnimationsOptions | undefined) =>
      options?.subtree === true ? [{ finished: start() }] : [],
  });
  return {
    cover,
    animations: {
      finish: () => {
        finish();
        running = null;
      },
    },
  };
}

/** `ms`, and then the frame the exit waits for once React has rendered. */
async function pass(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await act(() => vi.advanceTimersByTimeAsync(20));
}

async function end(animations: CoverAnimations): Promise<void> {
  animations.finish();
  await pass(0);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  document.getElementById("launch-cover")?.remove();
  vi.useRealTimers();
});

describe("the launch cover", () => {
  it("stays until its logo has arrived, then clears the logo and goes", async () => {
    const { cover, animations } = addCover();
    const view = render(
      <StrictMode>
        <LaunchCoverExit />
        <HiddenProbe />
      </StrictMode>,
    );

    await pass(5_000);
    expect(cover.dataset.leaving).toBeUndefined();
    expect(view.container.textContent).toBe("hidden");

    await end(animations);
    expect(cover.dataset.leaving).toBe("app");
    expect(cover.isConnected).toBe(true);
    expect(view.container.textContent).toBe("hidden");

    await end(animations);
    expect(cover.isConnected).toBe(false);
    expect(view.container.textContent).toBe("seen");
  });

  it("waits for a page that is still loading, through a change of holder", async () => {
    const { cover, animations } = addCover();
    const view = render(
      <StrictMode>
        <LaunchCoverExit />
        <BootSurface />
      </StrictMode>,
    );
    await end(animations);
    view.rerender(
      <StrictMode>
        <LaunchCoverExit />
        <HoldLaunchCover />
      </StrictMode>,
    );
    await pass(500);
    expect(cover.dataset.leaving).toBeUndefined();

    view.rerender(
      <StrictMode>
        <LaunchCoverExit />
      </StrictMode>,
    );
    await pass(0);
    expect(cover.dataset.leaving).toBe("app");
  });

  it.each([
    ["the question whether the tour is owed", <WhatsNewWait key="wait" />],
    ["the tour's code", <WhatsNewTour key="tour" setsUp={false} />],
  ])("hides the blank screen of %s", async (_name, blank) => {
    const { cover, animations } = addCover();
    const client = createAppQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <LaunchCoverExit />
        {blank}
      </QueryClientProvider>,
    );
    await end(animations);
    await pass(500);
    expect(cover.dataset.leaving).toBeUndefined();

    view.rerender(
      <QueryClientProvider client={client}>
        <LaunchCoverExit />
      </QueryClientProvider>,
    );
    await pass(0);
    expect(cover.dataset.leaving).toBe("app");
  });

  it("clears the logo before showing a page that takes too long", async () => {
    const { cover, animations } = addCover();
    render(
      <>
        <LaunchCoverExit />
        <HoldLaunchCover />
      </>,
    );
    await end(animations);
    await pass(900);
    expect(cover.dataset.leaving).toBeUndefined();

    await pass(100);
    expect(cover.dataset.leaving).toBe("app");
  });

  it("crossfades to a boot surface that takes too long, and goes with it", async () => {
    const { cover, animations } = addCover();
    const view = render(
      <>
        <LaunchCoverExit />
        <BootSurface />
      </>,
    );
    await end(animations);
    await pass(1_000);
    expect(cover.dataset.leaving).toBe("wait");
    expect(cover.isConnected).toBe(true);

    view.rerender(<LaunchCoverExit />);
    await pass(0);
    expect(cover.isConnected).toBe(false);
  });
});
