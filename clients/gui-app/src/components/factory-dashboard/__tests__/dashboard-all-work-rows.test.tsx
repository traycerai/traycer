import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import type { WorkItemSummary } from "@traycer/protocol/host/factory-dashboard";
import { DashboardAllWorkRows } from "@/components/factory-dashboard/dashboard-all-work-rows";
import type { WorkItemRow } from "@/components/factory-dashboard/factory-work-item-row";
import { deliveredItem } from "./work-answers";

const drawn = vi.hoisted((): string[] => []);

vi.mock(
  "@/components/factory-dashboard/factory-work-item-row",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    WorkItemRow: ({
      item,
      placed,
      onFocusChange,
    }: Parameters<typeof WorkItemRow>[0]) => {
      drawn.push(item.title);
      return (
        <tbody
          ref={placed?.ref}
          data-index={placed?.index}
          onFocus={() => onFocusChange?.(true)}
        >
          <tr>
            <td>
              <button type="button">{item.title}</button>
            </td>
          </tr>
        </tbody>
      );
    },
  }),
);

const ITEMS: readonly WorkItemSummary[] = Array.from({ length: 5 }, (_, at) =>
  deliveredItem(`Delivery ${String(at)}`, at, {}),
);

function List(): ReactNode {
  const scroller = useRef<HTMLDivElement | null>(null);
  return (
    <div ref={scroller} data-testid="scroller">
      <DashboardAllWorkRows
        items={ITEMS}
        scroller={scroller}
        onNearEnd={null}
      />
    </div>
  );
}

it("draws no row again when the list scrolls or another row takes the focus", () => {
  // jsdom lays nothing out, and a list with no height draws no row.
  const height = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockReturnValue(50);
  onTestFinished(() => height.mockRestore());
  render(<List />);
  expect(new Set(drawn).size).toBe(ITEMS.length);
  drawn.length = 0;

  const scroller = screen.getByTestId("scroller");
  act(() => {
    scroller.scrollTop = 40;
    fireEvent.scroll(scroller);
  });
  fireEvent.focus(screen.getByRole("button", { name: "Delivery 2" }));

  expect(drawn).toEqual([]);
});
