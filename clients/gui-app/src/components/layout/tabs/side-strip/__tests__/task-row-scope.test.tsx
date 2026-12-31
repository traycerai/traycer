import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { TabLeadingIcon } from "../../tab-leading-icon";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import { TaskListFoldMark } from "../task-list-row";

/**
 * What the Tasks-list row's agent meter does not reach: the top tab strip's
 * status glyph and the section heading's fold mark keep their own marks.
 */

afterEach(cleanup);

describe("marks the task row's meter does not replace", () => {
  it("keeps the top tab's running glyph, with no agent meter", () => {
    render(
      <TabLeadingIcon
        icon={null}
        titleGenerationPending={false}
        activityStatus="turn"
        indicatorState={EMPTY_NOTIFICATION_INDICATOR_STATE}
        tabId="tab-x"
        presentation="glyph"
      />,
    );

    expect(document.querySelector('[data-status-glyph="running"]')).not.toBe(
      null,
    );
    expect(document.querySelector('[data-testid="side-tab-meter"]')).toBeNull();
  });

  it("keeps the section heading's typing dots for working tasks", () => {
    render(<TaskListFoldMark needsYou={false} working />);

    expect(document.querySelector(".working-dots")).not.toBeNull();
    expect(document.querySelector('[data-testid="side-tab-meter"]')).toBeNull();
  });
});
