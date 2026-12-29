import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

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

/**
 * The same controls stay in place while opening. Only actions waiting
 * for permission may show disabled styling.
 * One line per control, difference and stage, so a failure lists them all.
 */
function controlProblems(drawn: readonly Frame[]): string[] {
  const loaded = new Map(
    drawn[drawn.length - 1].controls.map((control) => [control.key, control]),
  );
  const looks = (control: Control): string =>
    `cursor ${control.cursor}, colour ${control.color}, background ${control.background}`;
  const problems = new Set<string>();
  function checkAppearance(
    frame: Frame,
    key: string,
    control: Control,
    final: Control,
  ): void {
    // Session actions stay in place, pale and unclickable. Once attached
    // they must match the loaded controls even with the lists outstanding.
    if (frame.sessionReady === "false" && SESSION_ACTIONS.has(key)) {
      expect(control, key).toMatchObject({
        refusesInput: true,
        color: final.color,
        background: final.background,
      });
      expect(control.opacity, key).toBeCloseTo(final.opacity * 0.5, 2);
      return;
    }
    // Only the live Add artifact trigger uses aria-disabled. The inert
    // placeholder before the session opens has no hover interaction.
    if (
      HOST_GATES_WITHOUT_SNAPSHOT.has(key) &&
      control.refusesInput &&
      frame.stage !== "chat-snapshot"
    ) {
      if (
        frame.sessionReady === "true" &&
        key === "Add artifact#0" &&
        control.cursor !== "not-allowed"
      ) {
        problems.add(`${frame.stage}: ${key} cursor ${control.cursor}`);
      }
      return;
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
  }
  // The sweep reaches the canvas strip: the chat's tab and a strip action.
  const loadedKeys = [...loaded.keys()];
  expect(loadedKeys, "the chat's tab is in the sweep").toContain("strip/tab#0");
  expect(
    loadedKeys.filter(
      (key) => key.startsWith("strip/") && !key.includes("tab#"),
    ),
    "a strip action is in the sweep",
  ).not.toEqual([]);
  // Both actions are available to this signed-in editor once the task loads.
  HOST_GATES_WITHOUT_SNAPSHOT.forEach((key) => {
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
      checkAppearance(frame, key, control, final);
      // With a handle, a control refuses input only at a real host gate, and
      // a gate that needs the snapshot is still closed before it.
      if (
        frame.stage === "granted" &&
        frame.sessionReady === "true" &&
        HOST_GATES_WITHOUT_SNAPSHOT.has(key) &&
        !control.refusesInput
      ) {
        problems.add(`${frame.stage}: ${key} takes input before the snapshot`);
      }
      if (
        frame.sessionReady === "true" &&
        control.refusesInput &&
        !final.refusesInput &&
        !HOST_GATES_WITHOUT_SNAPSHOT.has(key)
      ) {
        problems.add(`${frame.stage}: ${key} refuses input with a handle`);
      }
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

const SESSION_ACTIONS = new Set([
  "More#0",
  "Add a bot#0",
  "More artifact actions#0",
]);

/** Controls whose action needs the snapshot (Add artifact: a writable role), so they stay closed once the handle exists. */
const HOST_GATES_WITHOUT_SNAPSHOT = new Set([
  "Rename task#0",
  "Add artifact#0",
]);

test("a new task keeps its sidebar, tab strip and empty folder selection from Send through the accepted send", async ({
  page,
}) => {
  // Keep this painted-frame claim independent of the task entrance motion.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    `${fixture("new-draft-shortcut")}?ack=held&stack=terminals&folders=none`,
  );
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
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
  await expect(page.getByTestId("task-panel-bot-row")).toHaveCount(1);
  const addBot = page.getByLabel("Add a bot", { exact: true });
  await expect.soft(addBot).toBeDisabled({ timeout: 1000 });
  // An early press on what needs the host does nothing: the create is still
  // held, so no menu, picker or dialog may open from the raw press.
  for (const control of [
    addBot,
    page.getByLabel("Add artifact", { exact: true }),
    page.getByTestId("epic-sidebar-more-artifacts"),
    page.getByTestId("epic-terminals-panel-add"),
    page.getByTestId("task-panel-more"),
  ]) {
    const box = await control.boundingBox();
    if (box === null) throw new Error("an early control has no box");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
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

  await expect(addBot).toBeEnabled();
  await expect(page.getByTestId("tile-surface-slot")).toHaveCount(1);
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
  await expect(
    page.locator('[data-chat-composer] [data-testid="folder-add"]'),
  ).toBeVisible();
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
  // The reference frame draws the always-shown controls the sweep compares
  // against: one at opacity 0 in every frame would otherwise match itself.
  // Rename task shows on hover only.
  expect(
    drawn[drawn.length - 1].controls
      .filter((control) => control.opacity > 0.02)
      .map((control) => control.key),
    "controls painted in the loaded frame",
  ).toEqual(
    expect.arrayContaining([
      "strip/tab#0",
      "Add artifact#0",
      ...SESSION_ACTIONS,
    ]),
  );
  expect(
    controlProblems(drawn),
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
  expect(slotConnected, "the tile slot is still in the page").toBe(true);
});
