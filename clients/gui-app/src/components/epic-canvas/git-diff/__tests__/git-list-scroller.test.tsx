import "@/__tests__/nested-focus-boundary-mock";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { GitChangedFileV11 } from "@traycer/protocol/host";
import { TooltipProvider } from "@/components/ui/tooltip";
import { GitFlatFileList } from "../git-flat-file-list";
import { GitListScroller } from "../git-list-scroller";

const SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const FIREFOX_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0";
const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// More than the list draws in full once it windows its rows.
const FILES: ReadonlyArray<GitChangedFileV11> = Array.from(
  { length: 150 },
  (_, index) => ({
    path: `src/file-${String(index).padStart(3, "0")}.ts`,
    previousPath: null,
    status: "modified",
    stage: "unstaged",
    isBinary: false,
    insertions: 1,
    deletions: 0,
    sizeBytes: 100,
    stagedOid: null,
    worktreeOid: null,
    gitlink: null,
  }),
);
const ALL_ROW_IDS = FILES.map((file) => `file-row-${file.path}`);

interface RenderedScroller {
  readonly scroller: HTMLElement;
  readonly scrollTo: () => void;
}

function renderScroller(userAgent: string): RenderedScroller {
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(userAgent);
  render(
    <TooltipProvider>
      <GitListScroller scrollerRef={undefined} testId="git-scroller">
        <GitFlatFileList
          epicId="epic-1"
          viewTabId="tab-1"
          hostId="host-1"
          runningDir="/repo"
          repositoryContext={null}
          files={FILES}
          pathRangesByPath={new Map()}
          activeFilePath={null}
          virtualized={false}
          nestedRows={false}
        />
      </GitListScroller>
    </TooltipProvider>,
  );
  const scroller = screen.getByTestId("git-scroller");
  // jsdom gives elements no `scrollTo` of their own.
  const scrollTo = vi.fn();
  Object.defineProperty(scroller, "scrollTo", {
    configurable: true,
    value: scrollTo,
  });
  return { scroller, scrollTo };
}

function drawnRowIds(): Array<string | null> {
  return screen
    .queryAllByTestId(/^file-row-/)
    .map((row) => row.getAttribute("data-testid"));
}

describe("<GitListScroller />", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it.each([
    { browser: "Safari (WebKit)", userAgent: SAFARI_UA },
    { browser: "Firefox", userAgent: FIREFOX_UA },
  ])(
    "draws every row of a long list and never writes the scroll position in $browser",
    ({ userAgent }) => {
      const { scroller, scrollTo } = renderScroller(userAgent);

      expect(drawnRowIds()).toEqual(ALL_ROW_IDS);
      expect(screen.queryByRole("list")).toBeNull();
      expect(screen.queryAllByRole("listitem")).toEqual([]);
      // No box of the scroller's own between it and the list.
      expect(screen.getByTestId("git-flat-file-list").parentElement).toBe(
        scroller,
      );

      fireEvent(scroller, new Event("scrollend"));

      expect(scrollTo).not.toHaveBeenCalled();
    },
  );

  it("draws only some rows of a long list and writes the scroll position on scrollend in Chrome", () => {
    const { scroller, scrollTo } = renderScroller(CHROME_UA);

    expect(drawnRowIds().length).toBeLessThan(FILES.length);
    expect(screen.getByRole("list")).toBe(
      screen.getByTestId("git-flat-file-list"),
    );

    fireEvent(scroller, new Event("scrollend"));

    expect(scrollTo).toHaveBeenCalled();
  });
});
