import { fireEvent, screen, within } from "@testing-library/react";
import type { ArchivedChatPagesRequest } from "@traycer/protocol/host/epic/archived-chat-pages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  archived,
  bot,
  cleanupBotsListAfterEach,
  HOST,
  mountBotsList,
  OWNER,
  resetBotsListBeforeEach,
  setShowArchived,
  thread,
} from "./task-panel-bots-list-test-fixture";

const mocks = vi.hoisted(() => ({
  archiveReads: [] as ArchivedChatPagesRequest[],
  capable: true,
}));

vi.mock(
  "@/hooks/host/use-host-negotiated-method-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/host/use-host-negotiated-method-version")
      >();
    return {
      ...actual,
      useHostNegotiatedMethodVersion: (
        ...args: Parameters<typeof actual.useHostNegotiatedMethodVersion>
      ) =>
        args[1] === "epic.listArchivedChatRecords"
          ? mocks.capable && { major: 1, minor: 0 }
          : actual.useHostNegotiatedMethodVersion(...args),
    };
  },
);

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostQuery: (...args: Parameters<typeof actual.useHostQuery>) => {
      if (args[0].method !== "epic.listArchivedChatRecords")
        return actual.useHostQuery(...args);
      const request = args[0].params as ArchivedChatPagesRequest;
      mocks.archiveReads.push(request);
      const data =
        request.kind === "counts"
          ? {
              kind: "counts",
              counts: request.groups.map((group) => ({
                kind: "count",
                group,
                count: group.kind === "threads" ? 1 : 0,
              })),
            }
          : {
              kind: "window",
              group: request.group,
              rows: [
                {
                  chatId: "older",
                  ownerUserId: OWNER,
                  originHostId: HOST,
                  kind: "thread",
                  title: "Thread older",
                  createdAt: 1,
                  updatedAt: 2,
                  archivedAt: 5,
                },
              ],
              next: null,
            };
      return { data, isError: false, isPending: false };
    },
  };
});

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("./task-panel-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);

beforeEach(() => {
  resetBotsListBeforeEach();
  mocks.capable = true;
  mocks.archiveReads.length = 0;
});

afterEach(cleanupBotsListAfterEach);

describe("archived threads from the addressed sidebar reader", () => {
  it("uses counts while closed and shows the window copy once even with a whole list", async () => {
    mountBotsList([bot("root", 1), archived(thread("older", "root", 2))]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    const disclosure = await panel.findByRole("button", {
      name: "1 archived thread",
    });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(panel.queryByTestId("task-panel-archived-thread-row")).toBeNull();
    expect(
      mocks.archiveReads.every((request) => request.kind === "counts"),
    ).toBe(true);
    fireEvent.click(disclosure);
    expect(
      await panel.findAllByTestId("task-panel-archived-thread-row"),
    ).toHaveLength(1);
    expect(mocks.archiveReads).toContainEqual(
      expect.objectContaining({
        kind: "window",
        group: {
          kind: "threads",
          parent: { chatId: "root", ownerUserId: OWNER, originHostId: HOST },
        },
        position: { kind: "offset", offset: 0 },
      }),
    );
  });

  it("keeps the existing sidebar rows on a peer without the method", () => {
    mocks.capable = false;
    mountBotsList([bot("root", 1), archived(thread("older", "root", 2))]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    expect(panel.getAllByTestId("task-panel-archived-thread-row")).toHaveLength(
      1,
    );
    expect(mocks.archiveReads).toHaveLength(0);
  });
});
