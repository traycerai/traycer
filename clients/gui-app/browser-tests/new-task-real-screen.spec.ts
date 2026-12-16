import { expect, test, type Page } from "@playwright/test";
import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// The Start Page fixture holds the create, tab claim and task snapshot
// separately so a single frame of loading UI in any of them is observable.

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** How one control of the sidebar or the tab strip is drawn and whether it takes input. */
interface Control {
  readonly key: string;
  /** Own opacity times every ancestor's. */
  readonly opacity: number;
  readonly cursor: string;
  readonly color: string;
  readonly background: string;
  /** `disabled`, `aria-disabled`, an inert ancestor or no pointer events. */
  readonly refusesInput: boolean;
  readonly refreshing: boolean;
}

interface Frame {
  readonly controls: readonly Control[];
  readonly stage: string;
  readonly shell: boolean;
  readonly sessionReady: string | null;
  readonly busy: number;
  readonly placeholder: string | null;
  readonly botRows: number;
  readonly botRow: Rect | null;
  readonly botRowText: string | null;
  readonly addFolder: Rect | null;
  readonly botsHeading: Rect | null;
  readonly botsHeadingText: string | null;
  readonly artifactsHeading: Rect | null;
  readonly artifactsEmpty: boolean;
  readonly terminalsText: string | null;
  readonly terminalsHeading: Rect | null;
  readonly addTerminal: Rect | null;
  readonly addTerminalDisabled: boolean | null;
  readonly tabLabels: readonly string[];
  /** The stacked panels' own controls, by test id; absent ones are null. */
  readonly panelControls: Readonly<Record<string, PanelControl | null>>;
}

interface PanelControl {
  readonly rect: Rect;
  readonly refusesInput: boolean;
}

/** The control each of Git Diff, File Tree and Sharing draws in its first frame. */
const PANEL_CONTROLS = [
  "git-diff-panel-more",
  "file-tree-workspace-picker-trigger",
  "epic-sharing-refresh-button",
] as const;

type Stack = "terminals" | "panels";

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
  return page.evaluate((panelTestIds) => {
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
    const controlsOf = (): Control[] => {
      const seen = new Map<string, number>();
      return [
        ...document.querySelectorAll(
          '[data-testid="epic-sidebar-column"] :is(button, [role="tab"], [role="button"], [role="switch"], input), [role="tablist"] :is(button, [role="tab"], [role="button"], input), [data-testid="tab-strip"] :is(button, [role="tab"], [role="button"], input)',
        ),
      ].map((element) => {
        const named =
          element.getAttribute("role") === "tab"
            ? `tab`
            : (element.getAttribute("aria-label") ??
              element.getAttribute("data-testid") ??
              `${element.closest("[data-testid]")?.getAttribute("data-testid") ?? "?"}:${element.tagName}`);
        // A bot's title and the connection status in More's name are data, not
        // the control's name.
        const name = named
          .replace(/New bot|Inspect project/g, "<bot>")
          .replace(/^More: .*/, "More");
        const region =
          element.closest('[data-testid="tab-strip"]') === null ? "" : "strip/";
        const count = seen.get(name) ?? 0;
        seen.set(name, count + 1);
        let opacity = 1;
        for (
          let node: Element | null = element;
          node !== null;
          node = node.parentElement
        ) {
          opacity *= Number(getComputedStyle(node).opacity);
        }
        const style = getComputedStyle(element);
        const refusesInput =
          (element instanceof HTMLButtonElement ||
            element instanceof HTMLInputElement) &&
          element.disabled
            ? true
            : element.getAttribute("aria-disabled") === "true" ||
              element.closest("[inert]") !== null ||
              style.pointerEvents === "none";
        return {
          key: `${region}${name}#${String(count)}`,
          opacity,
          cursor: style.cursor,
          color: style.color,
          background: style.backgroundColor,
          refreshing:
            element.querySelector(
              '[data-testid="epic-sharing-refresh-spinner"]',
            ) !== null,
          refusesInput,
        };
      });
    };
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
        controls: controlsOf(),
        stage: recorder.stage,
        shell: document.querySelector('[data-testid="epic-shell"]') !== null,
        sessionReady:
          document
            .querySelector('[data-testid="epic-shell"]')
            ?.getAttribute("data-session-ready") ?? null,
        busy,
        placeholder:
          [
            sidebar,
            ...document.querySelectorAll(
              '[role="tablist"], [data-chat-composer]',
            ),
          ]
            .flatMap((region) => [...(region?.querySelectorAll("*") ?? [])])
            .filter(
              (element) =>
                element.children.length === 0 &&
                /waiting for|loading|connecting|linking folder/i.test(
                  element.textContent,
                ),
            )
            .map(
              (element) =>
                `${element.textContent} in ${element.closest("[data-testid]")?.getAttribute("data-testid") ?? "?"}`,
            )[0] ?? null,
        botRows: document.querySelectorAll('[data-testid="task-panel-bot-row"]')
          .length,
        botRow: row === null ? null : rectOf(row),
        botRowText: row?.textContent ?? null,
        addFolder: rectOrNull(
          document.querySelector(
            '[data-chat-composer] [data-testid="folder-add"]',
          ),
        ),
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
        panelControls: Object.fromEntries(
          panelTestIds.map((id) => {
            const element = document.querySelector(`[data-testid="${id}"]`);
            if (element === null) return [id, null];
            return [
              id,
              {
                rect: rectOf(element),
                refusesInput:
                  (element instanceof HTMLButtonElement && element.disabled) ||
                  element.getAttribute("aria-disabled") === "true" ||
                  element.closest("[inert]") !== null ||
                  getComputedStyle(element).pointerEvents === "none",
              },
            ];
          }),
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
  }, PANEL_CONTROLS);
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

function inputProblem(
  frame: Frame,
  control: Control,
  final: Control,
  needsSnapshot: boolean,
): string | null {
  if (frame.sessionReady !== "true") return null;
  if (frame.stage === "granted" && needsSnapshot && !control.refusesInput)
    return `${frame.stage}: ${control.key} takes input before the snapshot`;
  // Refresh cannot start another read while the first one is in flight.
  if (
    control.refusesInput &&
    !final.refusesInput &&
    !needsSnapshot &&
    !control.refreshing
  )
    return `${frame.stage}: ${control.key} refuses input with a handle`;
  return null;
}

/**
 * Every control of the loaded (last) frame is drawn exactly as there in every
 * frame, disabled, inert or in transition included, and no frame has another
 * control: only whether it takes input may differ, and only at a real gate.
 * One line per control, difference and stage, so a failure lists them all.
 */
function controlProblems(drawn: readonly Frame[], panels: boolean): string[] {
  const needsSnapshot = new Set(["Rename task#0", "Add artifact#0"]);
  if (panels) {
    needsSnapshot.add("Email or GitHub handle#0");
    needsSnapshot.add("git-diff-no-folders:BUTTON#0");
  }
  const loaded = new Map(
    drawn[drawn.length - 1].controls.map((control) => [control.key, control]),
  );
  const looks = (control: Control): string =>
    `cursor ${control.cursor}, colour ${control.color}, background ${control.background}`;
  // One line per control, difference and stage, so a failure lists them all.
  const problems = new Set<string>();
  // The sweep reaches the canvas strip: the chat's tab and a strip action.
  const loadedKeys = [...loaded.keys()];
  expect(loadedKeys, "the chat's tab is in the sweep").toContain("strip/tab#0");
  expect(
    loadedKeys.filter(
      (key) => key.startsWith("strip/") && !key.includes("tab#"),
    ),
    "a strip action is in the sweep",
  ).not.toEqual([]);
  // These actions need the signed-in editor role carried by the task snapshot.
  needsSnapshot.forEach((key) => {
    expect(loaded.get(key), `${key} after the writable snapshot`).toMatchObject(
      {
        refusesInput: false,
      },
    );
  });
  for (const frame of drawn) {
    const present = new Map(
      frame.controls.map((control) => [control.key, control]),
    );
    for (const [key, final] of loaded) {
      const control = present.get(key);
      if (control === undefined) {
        problems.add(`${frame.stage}: ${key} missing`);
        continue;
      }
      if (Math.abs(control.opacity - final.opacity) > 0.02) {
        problems.add(
          `${frame.stage}: ${key} opacity ${String(control.opacity)} (loaded ${String(final.opacity)})`,
        );
      }
      if (looks(control) !== looks(final)) {
        problems.add(
          `${frame.stage}: ${key} drawn as ${looks(control)} (loaded ${looks(final)})`,
        );
      }
      const problem = inputProblem(
        frame,
        control,
        final,
        needsSnapshot.has(key),
      );
      if (problem !== null) problems.add(problem);
    }
    for (const control of frame.controls) {
      if (!loaded.has(control.key)) {
        problems.add(
          `${frame.stage}: ${control.key} is not in the loaded frame`,
        );
      }
    }
  }
  return [...problems];
}

/** Opens the Start Page fixture, types the first message and presses Send; the create is held. */
async function sendFirstMessage(page: Page, query: string): Promise<void> {
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await page.goto(`${fixture("new-draft-shortcut")}?${query}`);
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Fix the flaky upload test");
  await startRecording(page);
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() => window.__newTaskRealScreen?.created() ?? null),
    )
    .not.toBeNull();
}

async function runNewTaskThroughSend(page: Page, stack: Stack): Promise<void> {
  const panels = stack === "panels";
  // Five stacked sections need the height; the Terminals stack keeps its own.
  await page.setViewportSize({ width: 1280, height: panels ? 1400 : 800 });
  // `pending=1` installs `__instantTaskSend`, which only the panels case reads.
  await sendFirstMessage(
    page,
    `ack=held&stack=${stack}&folders=none${panels ? "&pending=1" : ""}`,
  );
  await expect(page.getByTestId("task-panel-bot-row")).toHaveCount(1);
  // An early press on what needs the host does nothing: the create is still
  // held, so no menu, picker or dialog may open from the raw press.
  for (const control of [
    page.getByLabel("Add artifact", { exact: true }),
    ...(panels
      ? PANEL_CONTROLS.map((id) => page.getByTestId(id))
      : [page.getByTestId("epic-terminals-panel-add")]),
    page.getByTestId("task-panel-more"),
  ]) {
    await expect(control).toBeVisible();
    const { x, y } = await centreOf(control);
    await page.mouse.click(x, y);
    // Checked after each press: a later press could close what an earlier one
    // opened before the assertion ran.
    await nextFrames(page, 3);
    await expect(
      page.locator(
        '[role="menu"], [role="dialog"], [data-testid="new-terminal-picker-popover"]',
      ),
    ).toHaveCount(0);
  }
  // The pointer leaves them, so no hover is left on a control once it is live.
  await page.mouse.move(1270, 790);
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
  if (panels) await expectOnlyCreate(page, reserved.tabId);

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

  // One evaluate, so no frame is sampled between the stage's label and the
  // delivery: every frame before it is still "granted" and gated.
  await page.evaluate(() => {
    if (window.__newTaskRecorder !== undefined)
      window.__newTaskRecorder.stage = "snapshot";
    window.__newTaskRealScreen?.deliverSnapshot();
  });
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await nextFrames(page, 2);

  // The chat accepts the first send before the task activity feed reports it.
  await setStage(page, "chat-snapshot");
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  await expect
    .poll(() => page.evaluate(() => window.__newTaskChat?.transport()))
    .toContain("chat.send Fix the flaky upload test");
  await nextFrames(page, 3);

  const slotConnected = await slot.evaluate((node) => node.isConnected);
  const frames = await page.evaluate(() => {
    window.__newTaskRecorder?.stop();
    return window.__newTaskRecorder?.frames ?? [];
  });

  expect(slotConnected, "the tile slot is still in the page").toBe(true);
  await expect(
    page.locator('[data-chat-composer] [data-testid="folder-add"]'),
  ).toBeVisible();
  expectTaskFrames(frames, panels);
}

function expectTaskFrames(frames: readonly Frame[], panels: boolean): void {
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
    new Set([
      "pre-ack",
      "acknowledged",
      "granted",
      "snapshot",
      "chat-snapshot",
    ]),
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
    if (!panels) {
      expect(frame.terminalsText, `empty Terminals ${where}`).toBe(
        "TerminalsNo terminals yet.",
      );
    }
    // The bot row says Working and Add folder stays through the epic snapshot's
    // record for it (titled Inspect project), the chat's own snapshot and the
    // accepted first message.
    expect(frame.botRowText, `bot activity ${where}`).toContain("Working");
    expectSameRect(frame.addFolder, reference.addFolder, `Add folder ${where}`);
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
    if (panels) {
      // Each panel's control is there from the first frame, where it stays,
      // and takes no input until the task has its session handle.
      for (const id of PANEL_CONTROLS) {
        const control = frame.panelControls[id];
        expect(control, `${id} missing ${where}`).not.toBeNull();
        expectSameRect(
          control?.rect ?? null,
          reference.panelControls[id]?.rect ?? null,
          `${id} ${where}`,
        );
        if (frame.sessionReady !== "true") {
          expect(control?.refusesInput, `${id} inert ${where}`).toBe(true);
        }
      }
    } else {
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
    }
    expectSameRect(
      frame.artifactsHeading,
      reference.artifactsHeading,
      `Artifacts heading ${where}`,
    );
  }
  expect(
    controlProblems(drawn, panels),
    "controls drawn unlike the loaded frame",
  ).toEqual([]);
  // The snapshot's bot, titled apart from the handoff's, arrived in the same
  // row, and the shell turned ready.
  const last = drawn[drawn.length - 1];
  expect(last.sessionReady).toBe("true");
  expect(last.botRowText).toContain("Inspect project");
  expect(last.tabLabels.join("|")).toContain("Inspect project");
  expect(drawn.some((frame) => frame.botRowText?.includes("New bot"))).toBe(
    true,
  );
}

test("a new task keeps its sidebar, tab strip and empty folder selection from Send through the accepted send", async ({
  page,
}) => {
  await runNewTaskThroughSend(page, "terminals");
});

test("a new task with no folders draws Git Diff, File Tree and Sharing in place and gates actions until ownership", async ({
  page,
}) => {
  await runNewTaskThroughSend(page, "panels");
});

test("a new task with the default folder shows it in File Tree and Git Diff while the create is held", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1400 });
  await sendFirstMessage(page, "ack=held&pending=1&stack=panels");
  await expect(page.getByTestId("task-panel-bot-row")).toHaveCount(1);
  await nextFrames(page, 4);
  const fileTree = page.getByTestId("file-tree-workspace-picker-trigger");
  const gitDiff = page.getByTestId("git-diff-repo-switcher-trigger");
  for (const trigger of [fileTree, gitDiff]) {
    await expect(trigger).toBeVisible();
    await expect(trigger).toContainText("project");
  }
  const reserved = await page.evaluate(
    () => window.__newTaskRealScreen?.reserved() ?? null,
  );
  if (reserved === null) throw new Error("expected the held reservation");
  const frames = await page.evaluate(() => {
    window.__newTaskRecorder?.stop();
    return window.__newTaskRecorder?.frames ?? [];
  });
  const drawn = frames.filter((frame) => frame.shell);
  expect(drawn.length).toBeGreaterThan(0);
  for (const frame of drawn) {
    expect(frame.busy, "busy elements while held").toBe(0);
    expect(frame.placeholder, "placeholder text while held").toBeNull();
  }
  await expectOnlyCreate(page, reserved.tabId);
});

async function expectOnlyCreate(page: Page, tabId: string): Promise<void> {
  const methods = await page.evaluate((tab) => {
    const created = window.__newTaskRealScreen?.created();
    if (!created || !window.__instantTaskSend)
      throw new Error("expected a held create with request recording");
    return window.__instantTaskSend.methodsFor([
      created.epicId,
      created.chatId,
      tab,
    ]);
  }, tabId);
  expect(methods, "requests naming the task before the answer").toEqual([
    "epic.create",
  ]);
}
