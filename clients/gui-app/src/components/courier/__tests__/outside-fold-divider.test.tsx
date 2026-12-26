import "../../../../__tests__/test-browser-apis";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OutsideFoldDivider } from "@/components/courier/outside-fold-divider";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import type { OutsideFoldHead } from "@/stores/chats/transcript-list-rows";

const HEAD: OutsideFoldHead = {
  events: ["message-1"],
  label: "PagerDuty · search",
  number: null,
  count: 1,
  written: false,
  open: false,
  sentAt: [],
};

afterEach(cleanup);

describe("OutsideFoldDivider", () => {
  it.each([
    { head: HEAD, line: "PagerDuty · search" },
    { head: { ...HEAD, count: 4 }, line: "PagerDuty · search · 4" },
    {
      head: { ...HEAD, label: "PagerDuty", count: 4, noun: "incidents" },
      line: "PagerDuty · 4 incidents",
    },
  ])("says $line", ({ head, line }) => {
    render(
      <ActivityGroupOpenStoreProvider store={null}>
        <OutsideFoldDivider head={head} />
      </ActivityGroupOpenStoreProvider>,
    );

    expect(screen.getByRole("button").textContent).toBe(line);
  });
});
