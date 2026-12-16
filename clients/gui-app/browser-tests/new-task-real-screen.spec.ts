import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

// A new task, on the stack of Bots, Artifacts and Terminals, from the host's acknowledgement of `epic.create` to its first
// snapshot, on the Start Page fixture (`?ack=held&stack=terminals`, see
// `src/__tests__/browser/new-task-real-screen-host.ts`). The page records the
// sidebar and the tab strip in every animation frame; the spec reads that
// record. The chat tile's own contents belong to the chat ticket, so nothing
// here looks inside it.

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Frame {
  readonly stage: string;
  readonly shell: boolean;
  readonly sessionReady: string | null;
  readonly busy: number;
  readonly placeholder: string | null;
  readonly botRows: number;
  readonly botRow: Rect | null;
  readonly botRowText: string | null;
  readonly botsHeading: Rect | null;
  readonly botsHeadingText: string | null;
  readonly artifactsHeading: Rect | null;
  readonly artifactsEmpty: boolean;
  readonly terminalsText: string | null;
  readonly terminalsHeading: Rect | null;
  readonly addTerminal: Rect | null;
  readonly addTerminalDisabled: boolean | null;
  readonly tabLabels: readonly string[];
}

interface Recorder {
  stage: string;
  frames: Frame[];
  stop: () => void;
}

declare global {
  interface Window {
    __newTaskRealScreen?: {
      readonly created: () => { epicId: string; chatId: string } | null;
      readonly acknowledge: () => void;
      readonly answered: () => boolean;
      readonly claimsFor: (tabId: string, epicId: string) => number;
      readonly reserved: () => { epicId: string; tabId: string } | null;
      readonly grantOwnership: () => void;
      readonly deliverSnapshot: () => void;
      readonly taskSurfaceLoaded: () => Promise<void>;
    };
    __newTaskRecorder?: Recorder;
  }
}

/** Ownership claims the window has made for a task's tab and epic. */
function claimsForTask(
  page: Page,
  task: { readonly tabId: string; readonly epicId: string },
): Promise<number> {
  return page.evaluate(
    (ids) => window.__newTaskRealScreen?.claimsFor(ids.tabId, ids.epicId) ?? -1,
    task,
  );
}

function startRecording(page: Page): Promise<void> {
  return page.evaluate(() => {
    const rectOf = (element: Element): Rect => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const rectOrNull = (element: Element | null): Rect | null =>
      element === null ? null : rectOf(element);
    const section = (id: string): Element | null =>
      document.querySelector(
        `[data-testid="epic-sidebar-column"] [data-left-panel-section-id="${id}"]`,
      );
    const heading = (id: string): Element | null =>
      section(id)?.querySelector("p") ?? null;
    const recorder: Recorder = {
      stage: "draft",
      frames: [],
      stop: () => undefined,
    };
    let running = true;
    recorder.stop = () => {
      running = false;
    };
    const sample = (): void => {
      if (!running) return;
      const sidebar = document.querySelector(
        '[data-testid="epic-sidebar-column"]',
      );
      const regions = [
        sidebar,
        document.querySelector('[data-testid="tile-canvas"]'),
        ...document.querySelectorAll('[role="tablist"]'),
      ].filter((region) => region !== null);
      const busy = regions.reduce(
        (sum, region) =>
          sum +
          region.querySelectorAll('[aria-busy="true"], [data-slot="skeleton"]')
            .length,
        0,
      );
      const bots = heading("bots");
      const artifacts = heading("artifacts");
      const addTerminal = document.querySelector(
        '[data-testid="epic-terminals-panel-add"]',
      );
      const row = document.querySelector('[data-testid="task-panel-bot-row"]');
      recorder.frames.push({
        stage: recorder.stage,
        shell: document.querySelector('[data-testid="epic-shell"]') !== null,
        sessionReady:
          document
            .querySelector('[data-testid="epic-shell"]')
            ?.getAttribute("data-session-ready") ?? null,
        busy,
        placeholder:
          [sidebar, ...document.querySelectorAll('[role="tablist"]')]
            .flatMap((region) => [...(region?.querySelectorAll("*") ?? [])])
            .filter(
              (element) =>
                element.children.length === 0 &&
                /waiting for|loading|connecting/i.test(element.textContent),
            )
            .map(
              (element) =>
                `${element.textContent} in ${element.closest("[data-testid]")?.getAttribute("data-testid") ?? "?"}`,
            )[0] ?? null,
        botRows: document.querySelectorAll('[data-testid="task-panel-bot-row"]')
          .length,
        botRow: row === null ? null : rectOf(row),
        botRowText: row?.textContent ?? null,
        botsHeading: rectOrNull(bots),
        botsHeadingText:
          section("bots")
            ?.querySelector("p")
            ?.parentElement?.textContent.trim() ?? null,
        artifactsHeading: rectOrNull(artifacts),
        artifactsEmpty:
          section("artifacts")?.textContent.includes("No artifacts yet.") ===
          true,
        terminalsText: section("terminals")?.textContent ?? null,
        terminalsHeading: rectOrNull(heading("terminals")),
        addTerminal: rectOrNull(addTerminal),
        addTerminalDisabled:
          addTerminal instanceof HTMLButtonElement
            ? addTerminal.disabled
            : null,
        tabLabels: [...document.querySelectorAll('[role="tab"]')].map(
          (tab) => tab.textContent,
        ),
      });
      requestAnimationFrame(sample);
    };
    // The press itself starts the pre-ack stage, so the first frame after it
    // is the first frame of that stage.
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter" && recorder.stage === "draft")
          recorder.stage = "pre-ack";
      },
      { capture: true },
    );
    window.__newTaskRecorder = recorder;
    requestAnimationFrame(sample);
  });
}

function setStage(page: Page, stage: string): Promise<void> {
  return page.evaluate((name) => {
    if (window.__newTaskRecorder !== undefined) {
      window.__newTaskRecorder.stage = name;
    }
  }, stage);
}

function expectSameRect(
  actual: Rect | null,
  expected: Rect | null,
  what: string,
): void {
  expect(actual, `${what} missing`).not.toBeNull();
  expect(expected, `${what} missing in the first frame`).not.toBeNull();
  if (actual === null || expected === null) return;
  for (const edge of ["x", "y", "width", "height"] as const) {
    expect(
      Math.abs(actual[edge] - expected[edge]),
      `${what} ${edge}`,
    ).toBeLessThanOrEqual(0.5);
  }
}

test("a new task's sidebar and tab strip never show a loading state or move from the press through the acknowledgement to the first snapshot", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("new-draft-shortcut")}?ack=held&stack=terminals`);
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Fix the flaky upload test");
  await page.evaluate(() => window.__newTaskRealScreen?.taskSurfaceLoaded());
  await startRecording(page);
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() => window.__newTaskRealScreen?.created() ?? null),
    )
    .not.toBeNull();
  await expect(page.getByTestId("task-panel-bot-row")).toHaveCount(1);
  const slot = await page.getByTestId("tile-surface-slot").elementHandle();
  // The main process hears nothing of the task until its tab is placed. The
  // reservation is read now: it is gone once the task's route shows.
  const reserved = await page.evaluate(
    () => window.__newTaskRealScreen?.reserved() ?? null,
  );
  if (reserved === null) throw new Error("expected the Send's reservation");
  expect(await claimsForTask(page, reserved)).toBe(0);
  await nextFrames(page, 2);
  expect(await claimsForTask(page, reserved)).toBe(0);

  // The host answers, and the main process holds the window's ownership
  // claim: the controller acquires nothing until it is granted, and the task
  // looks as it did before the answer.
  await page.evaluate(() => {
    if (window.__newTaskRecorder !== undefined)
      window.__newTaskRecorder.stage = "acknowledged";
    window.__newTaskRealScreen?.acknowledge();
  });
  await expect
    .poll(() =>
      page.evaluate(() => window.__newTaskRealScreen?.answered() ?? false),
    )
    .toBe(true);
  await nextFrames(page, 4);
  // The placed tab's claim has arrived and is held: the controller has
  // acquired nothing.
  await expect.poll(() => claimsForTask(page, reserved)).toBe(1);
  await expect(page.getByTestId("epic-shell")).toHaveAttribute(
    "data-session-ready",
    "false",
  );

  await page.evaluate(() => {
    if (window.__newTaskRecorder !== undefined)
      window.__newTaskRecorder.stage = "granted";
    window.__newTaskRealScreen?.grantOwnership();
  });
  await expect(page.getByTestId("epic-shell")).toHaveAttribute(
    "data-session-ready",
    "true",
  );
  await nextFrames(page, 2);

  await setStage(page, "snapshot");
  await page.evaluate(() => {
    window.__newTaskRealScreen?.deliverSnapshot();
  });
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await nextFrames(page, 2);

  const slotConnected = await slot.evaluate((node) => node.isConnected);
  const frames = await page.evaluate(() => {
    window.__newTaskRecorder?.stop();
    return window.__newTaskRecorder?.frames ?? [];
  });

  // From the first frame with the task's shell, its sidebar and tab strip
  // are whole in every frame.
  const first = frames.findIndex((frame) => frame.shell);
  expect(first).toBeGreaterThanOrEqual(0);
  // The frame after the press is the first with the shell.
  expect(frames[first].stage).toBe("pre-ack");
  expect(
    frames.slice(0, first).map((frame) => frame.stage),
    "frames before the first with the shell",
  ).toEqual(Array<string>(first).fill("draft"));
  const drawn = frames.slice(first);
  expect(new Set(drawn.map((frame) => frame.stage))).toEqual(
    new Set(["pre-ack", "acknowledged", "granted", "snapshot"]),
  );
  const [reference] = drawn;
  for (const frame of drawn) {
    const where = `in a frame at stage ${frame.stage}`;
    expect(frame.busy, `busy elements ${where}`).toBe(0);
    expect(frame.placeholder, `placeholder text ${where}`).toBeNull();
    expect(frame.botRows, `bot rows ${where}`).toBe(1);
    expect(frame.botsHeadingText, `bots heading ${where}`).toMatch(
      /bots\s*1$/i,
    );
    expect(frame.terminalsText, `empty Terminals ${where}`).toBe(
      "TerminalsNo terminals yet.",
    );
    expect(frame.artifactsEmpty, `empty Artifacts ${where}`).toBe(true);
    expect(frame.tabLabels.join("|"), `the chat's tab ${where}`).toMatch(
      /New bot|Inspect project/,
    );
    if (frame.stage === "pre-ack" || frame.stage === "acknowledged") {
      expect(frame.sessionReady, `epic shell ${where}`).toBe("false");
    } else {
      expect(frame.sessionReady, `epic shell ${where}`).toBe("true");
    }
    expectSameRect(frame.botRow, reference.botRow, `bot row ${where}`);
    expectSameRect(
      frame.botsHeading,
      reference.botsHeading,
      `Bots heading ${where}`,
    );
    expectSameRect(
      frame.addTerminal,
      reference.addTerminal,
      `Terminals add button ${where}`,
    );
    // Off while the task has no session handle; on from the ownership grant.
    expect(
      frame.addTerminalDisabled,
      `Terminals add button disabled ${where}`,
    ).toBe(frame.sessionReady !== "true");
    expectSameRect(
      frame.terminalsHeading,
      reference.terminalsHeading,
      `Terminals heading ${where}`,
    );
    expectSameRect(
      frame.artifactsHeading,
      reference.artifactsHeading,
      `Artifacts heading ${where}`,
    );
  }
  // The snapshot's bot, titled apart from the handoff's, arrived in the same
  // row, and the shell turned ready.
  const last = drawn[drawn.length - 1];
  expect(last.sessionReady).toBe("true");
  expect(last.botRowText).toContain("Inspect project");
  expect(last.tabLabels.join("|")).toContain("Inspect project");
  expect(drawn.some((frame) => frame.botRowText?.includes("New bot"))).toBe(
    true,
  );
  expect(slotConnected, "the tile slot is still in the page").toBe(true);
});
