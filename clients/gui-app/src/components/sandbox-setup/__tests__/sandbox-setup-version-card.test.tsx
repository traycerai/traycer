import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  ChatDiffTargetContext,
  type ChatSnapshotDiffOpener,
} from "@/components/chat/chat-diff-target";
import type { SandboxSetupVersion } from "../sandbox-setup-account";
import { SandboxSetupCardFooter } from "../sandbox-setup-card-footer";
import { SandboxSetupVersionCard } from "../sandbox-setup-version-card";

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-environment", () => ({
  useSandboxSetupEnvironment: () => ({ name: "Personal", openSetup: null }),
}));

const api = { owner: "acme", repo: "api" };
const web = { owner: "acme", repo: "web" };

function versionFor(
  repositories: SandboxSetupVersion["content"]["repositories"],
  content: Partial<SandboxSetupVersion["content"]["card"]>,
  repositoryVersions: SandboxSetupVersion["content"]["repositoryVersions"],
): SandboxSetupVersion {
  return {
    versionId: "11111111-1111-4111-8111-111111111111",
    os: "linux",
    state: "ready",
    current: true,
    replaced: false,
    sender: null,
    approver: null,
    discarder: null,
    baseVersionId: null,
    sourceHostId: null,
    author: null,
    proposalRepositories: repositories,
    baseScript: "echo base\n",
    content: {
      script: "echo proposed\n",
      needsSecrets: false,
      repositories,
      repositoryVersions,
      card: {
        summary: "Install tools",
        installed: [],
        checks: [],
        toCommit: [],
        updates: [],
        downloadUrls: [],
        ...content,
      },
    },
  };
}

function version(
  content: Partial<SandboxSetupVersion["content"]["card"]>,
  repositoryVersions: SandboxSetupVersion["content"]["repositoryVersions"],
) {
  return versionFor([api, web], content, repositoryVersions);
}

function card(shown: SandboxSetupVersion) {
  return (
    <SandboxSetupVersionCard
      environmentId="environment-1"
      repositories={shown.proposalRepositories}
      version={shown}
      badge={null}
      note={null}
      footer={null}
    />
  );
}

/** Opens the Installs row and reads each tool's line of its table. */
function installedRows() {
  fireEvent.click(screen.getByRole("button", { name: /^Installs/ }));
  const rows = within(screen.getByRole("table")).getAllByRole("row");
  return rows.slice(1).map((row) => [
    within(row).getByRole("rowheader").textContent,
    ...within(row)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ]);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("sandbox setup version card", () => {
  it("lists each tool with only the repositories that ask for that exact tool and version", () => {
    render(
      card(
        version(
          {
            installed: [
              { tool: "node", version: "22" },
              { tool: "node", version: "20" },
              { tool: "bun", version: "1.4" },
            ],
          },
          [
            { tool: "node", version: "22", repository: api },
            { tool: "node", version: "20", repository: web },
            { tool: "bun", version: "1.4", repository: api },
            { tool: "bun", version: "1.4", repository: web },
          ],
        ),
      ),
    );

    expect(installedRows()).toEqual([
      ["node", "22", "api"],
      ["node", "20", "web"],
      ["bun", "1.4", "api, web"],
    ]);
  });

  it("names a repository's owner where another in the setup shares its name", () => {
    const aWeb = { owner: "a", repo: "web" };
    const bWeb = { owner: "b", repo: "web" };
    render(
      card(
        versionFor(
          [aWeb, bWeb, api],
          {
            installed: [
              { tool: "node", version: "22" },
              { tool: "bun", version: "1.4" },
            ],
          },
          [
            { tool: "node", version: "22", repository: aWeb },
            { tool: "bun", version: "1.4", repository: bWeb },
            { tool: "bun", version: "1.4", repository: api },
          ],
        ),
      ),
    );

    expect(installedRows()).toEqual([
      ["node", "22", "a/web"],
      ["bun", "1.4", "b/web, api"],
    ]);
  });

  it("opens the checks by itself when one fails, with the failing one first", () => {
    render(
      card(
        version(
          {
            checks: [
              { name: "lint", outcome: "passed", detail: null },
              { name: "unit", outcome: "failed", detail: "2 tests fail" },
            ],
          },
          [],
        ),
      ),
    );

    const row = screen.getByRole("button", {
      name: /^Checks\s*1 passed\s*·\s*1 failing: unit/,
    });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["unit failed2 tests fail", "lint passed"]);
  });

  it("keeps the checks closed while none fails, and shows their detail once opened", () => {
    render(
      card(
        version(
          {
            checks: [
              { name: "lint", outcome: "passed", detail: "No warnings" },
            ],
          },
          [],
        ),
      ),
    );

    const row = screen.getByRole("button", { name: /^Checks\s*1 passed/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("No warnings")).toBeNull();
    fireEvent.click(row);
    expect(screen.getByText("No warnings")).toBeTruthy();
  });

  it("shows both of two checks that share a name, without a duplicate key", () => {
    const errors = vi.spyOn(console, "error");
    render(
      card(
        version(
          {
            checks: [
              { name: "test", outcome: "passed", detail: "in api" },
              { name: "test", outcome: "passed", detail: "in web" },
            ],
          },
          [],
        ),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: /^Checks/ }));

    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["test passedin api", "test passedin web"]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("opens the full diff of both scripts from beside the Script row", () => {
    const onClick = vi.fn();
    const target = () => ({ onClick, onDoubleClick: vi.fn(), dragData: null });
    const text = vi.fn(target);
    const opener: ChatSnapshotDiffOpener = {
      segment: target,
      cumulative: target,
      cumulativeBundle: target,
      hash: target,
      text,
    };
    render(
      <ChatDiffTargetContext.Provider value={opener}>
        {card(version({}, []))}
      </ChatDiffTargetContext.Provider>,
    );

    const row = screen.getByRole("button", { name: /^Script/ });
    const fullDiff = screen.getByRole("button", {
      name: "Full diff: Setup script",
    });
    expect(row.contains(fullDiff)).toBe(false);
    expect(fullDiff.classList).toContain("@max-md:min-h-11");
    fireEvent.click(fullDiff);

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(text).toHaveBeenLastCalledWith({
      textId: "setup-script:11111111-1111-4111-8111-111111111111",
      filePath: "setup.sh",
      beforeContent: "echo base\n",
      afterContent: "echo proposed\n",
      title: "Setup script",
    });
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });

  it("offers no full diff where nothing can open one", () => {
    render(card(version({}, [])));

    expect(screen.getByRole("button", { name: /^Script/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Full diff/ })).toBeNull();
  });

  it("pins the footer while the card is taller than the view, rows closed, and lets go once it fits", () => {
    const resizes: Array<() => void> = [];
    class StubResizeObserver implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizes.push(() => callback([], this));
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    const shown = version({}, []);
    const view = render(
      <div style={{ overflowY: "auto" }}>
        <SandboxSetupVersionCard
          environmentId="environment-1"
          repositories={shown.proposalRepositories}
          version={shown}
          badge={null}
          note={null}
          footer={
            <SandboxSetupCardFooter
              actions={{
                primary: {
                  label: "Save",
                  onPress: () => undefined,
                  working: false,
                  disabled: false,
                },
                secondary: null,
                discard: null,
              }}
              message={null}
            />
          }
        />
      </div>,
    );
    const footer = screen.getByRole("button", { name: "Save" }).parentElement
      ?.parentElement;
    // What overlays the foot of the view, as tall as the footer measures it.
    const covered = footer?.firstElementChild?.firstElementChild;
    const scroller = view.container.firstElementChild;
    if (!footer || !covered || !scroller)
      throw new Error("Expected the card's footer in its scroller");
    let cardHeight = 500;
    Object.defineProperty(screen.getByRole("region"), "offsetHeight", {
      get: () => cardHeight,
    });
    Object.defineProperty(scroller, "clientHeight", { get: () => 600 });
    Object.defineProperty(covered, "offsetHeight", { get: () => 150 });
    const resize = () =>
      act(() => {
        for (const report of resizes) report();
      });

    // Shorter than the scroller, but not than the part of it a person sees.
    resize();
    expect(footer.classList.contains("sticky")).toBe(true);

    cardHeight = 400;
    resize();
    expect(footer.classList.contains("sticky")).toBe(false);
  });
});
