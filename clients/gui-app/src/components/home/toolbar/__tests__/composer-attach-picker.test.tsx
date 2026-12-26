/**
 * The task composer's Attach control, `ComposerAttachImageButton`: its Layout
 * region, its re-pick and its split of a pick between images and other files.
 * That its input takes any file is held by `composer-toolbar-left.test.tsx`.
 */
import type { ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerTileIdProvider } from "@/components/home/composer/composer-tile-context";
import { ComposerAttachImageButton } from "@/components/home/toolbar/composer-attach-image-button";
import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

// The button calls this once a render; the real region hook still answers.
const buttonRender = vi.hoisted(() => vi.fn());
vi.mock(
  "@/components/layout-editor/use-layout-region",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/layout-editor/use-layout-region")
      >();
    return {
      ...actual,
      useLayoutRegion: (args: Parameters<typeof actual.useLayoutRegion>[0]) => {
        buttonRender();
        return actual.useLayoutRegion(args);
      },
    };
  },
);

const onAttachImages = vi.fn<(files: ReadonlyArray<File>) => void>();
const onAttachFiles = vi.fn<(files: ReadonlyArray<File>) => void>();

function TestHostReadiness(props: {
  readonly startPageAwaitingHost: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const base = useHostReadinessController();
  return (
    <HostReadinessControllerContext.Provider
      value={{
        ...base,
        startPageAwaitingHost: props.startPageAwaitingHost,
        hasBeenDefaultHostReady: !props.startPageAwaitingHost,
      }}
    >
      {props.children}
    </HostReadinessControllerContext.Provider>
  );
}

function attachScene(opts: {
  readonly tileId: string;
  readonly startPageAwaitingHost: boolean;
}): ReactNode {
  return (
    <TooltipProvider delayDuration={0}>
      <TestHostReadiness startPageAwaitingHost={opts.startPageAwaitingHost}>
        <ComposerTileIdProvider tileId={opts.tileId}>
          <ComposerAttachImageButton
            onAttachImages={onAttachImages}
            onAttachFiles={onAttachFiles}
          />
        </ComposerTileIdProvider>
      </TestHostReadiness>
    </TooltipProvider>
  );
}

function renderButton(): HTMLElement {
  return render(attachScene({ tileId: "chat-1", startPageAwaitingHost: false }))
    .container;
}

function pickerInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error("the control has no file input");
  return input;
}

function file(name: string, type: string): File {
  return new File(["bytes"], name, { type });
}

beforeEach(() => {
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  onAttachImages.mockReset();
  onAttachFiles.mockReset();
});

describe("<ComposerAttachImageButton />", () => {
  it("is the Layout region attachImage, and Layout hiding it removes the control with its file input", () => {
    const container = renderButton();
    expect(
      screen
        .getByRole("button", { name: "Attach" })
        .getAttribute("data-layout-region"),
    ).toBe("attachImage");

    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("attachImage", { shown: "hidden" });
    });

    expect(screen.queryByRole("button", { name: "Attach" })).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it("fires again when the same file is picked again", async () => {
    const user = userEvent.setup();
    const input = pickerInput(renderButton());
    const shot = file("shot.png", "image/png");

    await user.upload(input, shot);
    await user.upload(input, shot);

    expect(onAttachImages).toHaveBeenCalledTimes(2);
  });

  it("splits a mixed pick: images to the image route, the rest to the file route, each in pick order", async () => {
    const user = userEvent.setup();
    const input = pickerInput(renderButton());
    const first = file("first.png", "image/png");
    const notes = file("notes.pdf", "application/pdf");
    const second = file("second.jpg", "image/jpeg");
    const data = file("data.csv", "text/csv");

    await user.upload(input, [first, notes, second, data]);

    expect(onAttachImages).toHaveBeenCalledTimes(1);
    expect(onAttachImages).toHaveBeenCalledWith([first, second]);
    expect(onAttachFiles).toHaveBeenCalledTimes(1);
    expect(onAttachFiles).toHaveBeenCalledWith([notes, data]);
  });

  it("on landing while the host starts: disables Attach with the starting tooltip, ignores clicks, and enables once ready", async () => {
    const user = userEvent.setup();
    const rendered = render(
      attachScene({ tileId: "landing", startPageAwaitingHost: true }),
    );
    const input = pickerInput(rendered.container);
    const clickSpy = vi
      .spyOn(input, "click")
      .mockImplementation(() => undefined);

    const disabledButton = screen.getByRole("button", { name: "Attach" });
    expect(
      disabledButton instanceof HTMLButtonElement && disabledButton.disabled,
    ).toBe(true);

    await user.click(disabledButton);
    expect(clickSpy).not.toHaveBeenCalled();

    const triggerSpan = disabledButton.parentElement;
    if (triggerSpan === null) throw new Error("expected tooltip wrapper span");
    await user.hover(triggerSpan);
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      HOST_PROGRESS_IDLE_HEADING,
    );

    rendered.rerender(
      attachScene({ tileId: "landing", startPageAwaitingHost: false }),
    );

    const enabledButton = screen.getByRole("button", { name: "Attach" });
    expect(
      enabledButton instanceof HTMLButtonElement && enabledButton.disabled,
    ).toBe(false);
    await user.hover(enabledButton);
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Attach",
    );

    await user.click(enabledButton);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    { where: "a chat", tileId: "chat-1", redraws: 0 },
    { where: "the Start page", tileId: "landing", redraws: 1 },
  ])(
    "renders $redraws more time(s) in $where when the readiness controller changes",
    ({ tileId, redraws }) => {
      // One element for both renders, so only a context read redraws it.
      const button = (
        <ComposerTileIdProvider tileId={tileId}>
          <ComposerAttachImageButton
            onAttachImages={onAttachImages}
            onAttachFiles={onAttachFiles}
          />
        </ComposerTileIdProvider>
      );
      const scene = (startPageAwaitingHost: boolean): ReactNode => (
        <TooltipProvider delayDuration={0}>
          <TestHostReadiness startPageAwaitingHost={startPageAwaitingHost}>
            {button}
          </TestHostReadiness>
        </TooltipProvider>
      );
      const rendered = render(scene(false));
      buttonRender.mockClear();

      rendered.rerender(scene(true));

      expect(buttonRender).toHaveBeenCalledTimes(redraws);
    },
  );

  it("keeps Attach enabled on non-landing chat tiles even while startPageAwaitingHost is true", async () => {
    const user = userEvent.setup();
    const rendered = render(
      attachScene({ tileId: "chat-1", startPageAwaitingHost: true }),
    );
    const input = pickerInput(rendered.container);
    const clickSpy = vi
      .spyOn(input, "click")
      .mockImplementation(() => undefined);

    const button = screen.getByRole("button", { name: "Attach" });
    expect(button instanceof HTMLButtonElement && button.disabled).toBe(false);
    await user.click(button);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});
