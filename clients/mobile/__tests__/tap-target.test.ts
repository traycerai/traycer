import { afterEach, describe, expect, it } from "vitest";
import { getCurrentScope, getIsolationScope, init } from "@sentry/browser";
import { htmlTreeAsString } from "@sentry/browser-utils";
import { projectBreadcrumb, tapTargetOf } from "../src/report-egress";
import { sentryInitOptions } from "../src/sentry";
import { fieldOf, resetSentry } from "./sentry-test-support";

const DSN = "https://public@sentry.invalid/1";
const SHAPED =
  'div[data-testid="tile-canvas"] > button[data-testid="canvas-zoom-menu"]';
const CLICKED =
  'body > div[data-testid="tile-canvas"] > button[data-testid="canvas-zoom-menu"]';

afterEach(async () => {
  document.body.replaceChildren();
  await resetSentry();
});

/**
 * The build lead's element: a control whose label and title name the task.
 * The SDK's own description of it carries those words. Ours must not.
 */
function secretButton(): HTMLButtonElement {
  const tile = document.createElement("div");
  tile.setAttribute("data-testid", "tile-canvas");
  const button = document.createElement("button");
  button.setAttribute("data-testid", "canvas-zoom-menu");
  button.setAttribute("aria-label", "Open task Secret title");
  button.setAttribute("title", "Secret title");
  button.setAttribute("name", "x");
  tile.append(button);
  document.body.append(tile);
  return button;
}

function buttonWithTestId(testId: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.setAttribute("data-testid", testId);
  return button;
}

function clickMessage(): string | undefined {
  for (const scope of [getIsolationScope(), getCurrentScope()]) {
    const crumbs = scope.getScopeData().breadcrumbs ?? [];
    for (let index = crumbs.length - 1; index >= 0; index -= 1) {
      const crumb = crumbs[index];
      if (crumb?.category === "ui.click") {
        return crumb.message;
      }
    }
  }
  return undefined;
}

describe("tapTargetOf", () => {
  it("drops the SDK description, which carries the label and the title", () => {
    const button = secretButton();
    const sdkDescription = htmlTreeAsString(button);
    expect(sdkDescription).toContain("Secret");
    expect(sdkDescription).toContain("aria-label");

    const projected = projectBreadcrumb({
      category: "ui.click",
      message: sdkDescription,
    });
    expect(projected.message).toBeUndefined();
    expect(JSON.stringify(projected)).not.toContain("Secret");
  });

  it("names a real click by the tag and test id, up to the body", () => {
    const button = secretButton();
    const options = sentryInitOptions(
      {
        sentryDsn: DSN,
        sentryRelease: "traycer-mobile@1.4.0",
        environment: "production",
      },
      () => ({
        send: () => Promise.resolve({ statusCode: 200 }),
        flush: () => Promise.resolve(true),
      }),
      true,
    );
    if (options === null) {
      throw new Error("sentryInitOptions returned null for a configured DSN");
    }
    // The default integrations stay on: the breadcrumbs integration is what
    // turns the click into a ui.click trail entry.
    init({ ...options });

    button.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );

    const message = clickMessage();
    expect(message).toBe(CLICKED);
    expect(message).not.toContain("Secret");
    expect(message).not.toContain("aria-label");
    expect(tapTargetOf(button)).toBe(CLICKED);
  });

  it("keeps a hyphenated test id and drops one that embeds a path, a name, a repo, or is too long", () => {
    expect(
      tapTargetOf(
        buttonWithTestId(
          "epic-sidebar-item-3f2b9c1e-1111-4a2b-9c3d-abcdefabcdef",
        ),
      ),
    ).toBe(
      'button[data-testid="epic-sidebar-item-3f2b9c1e-1111-4a2b-9c3d-abcdefabcdef"]',
    );
    expect(tapTargetOf(buttonWithTestId("file-row-src/a.ts"))).toBe("button");
    expect(
      tapTargetOf(
        buttonWithTestId("stop-sharing-choice-row-variable-OPENAI_KEY"),
      ),
    ).toBe("button");
    expect(
      tapTargetOf(buttonWithTestId("pr-detail:github.com:owner:repo")),
    ).toBe("button");
    expect(tapTargetOf(buttonWithTestId("a".repeat(121)))).toBe("button");
  });

  it("keeps a message that is already a tap target, for a click and a keystroke", () => {
    for (const category of ["ui.click", "ui.input"]) {
      const projected = projectBreadcrumb({
        category,
        message: SHAPED,
        type: "default",
      });
      expect(fieldOf(projected, "message")).toBe(SHAPED);
      expect(JSON.stringify(projected)).not.toContain("Secret");
    }
  });
});
