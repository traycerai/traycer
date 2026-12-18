import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DetailedViewMenuItem } from "@/components/epic-canvas/canvas/tab-strip";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

const EPIC = "eye-menu-icon";
const BOT = "eye-menu-bot";
const HOST = "eye-menu-host";

afterEach(() => {
  cleanup();
  coolAllEpics();
  setCourierDetailedView(BOT, false);
});

function renderMenuItem(): void {
  warmEpic(EPIC, [
    chatProjection(BOT, {
      chatKind: "bot",
      hostId: HOST,
      oldHistory: { version: 1, state: "new" },
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("task was not warmed");
  function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext value={handle}>
        <DropdownMenu open>
          <DropdownMenuContent>{props.children}</DropdownMenuContent>
        </DropdownMenu>
      </EpicSessionContext>
    );
  }
  render(
    <DetailedViewMenuItem
      chat={{ chatId: BOT, hostId: HOST, instanceId: "eye-menu-tile" }}
      onSwitched={() => undefined}
    />,
    { wrapper: Wrapper },
  );
}

function expectMenuIcon(item: HTMLElement, expected: string): void {
  expect(item.querySelector(`svg.${expected}`)).not.toBeNull();
  const other = expected === "lucide-eye" ? "lucide-eye-closed" : "lucide-eye";
  expect(item.querySelector(`svg.${other}`)).toBeNull();
}

describe("Detailed view menu item eye icon", () => {
  it("tracks Focused and Detailed view across selection", () => {
    setCourierDetailedView(BOT, false);
    renderMenuItem();
    let item = screen.getByRole("menuitem", { name: "Detailed view" });
    expectMenuIcon(item, "lucide-eye-closed");
    fireEvent.click(item);
    item = screen.getByRole("menuitem", { name: "Leave detailed view" });
    expectMenuIcon(item, "lucide-eye");
    fireEvent.click(item);
    expectMenuIcon(
      screen.getByRole("menuitem", { name: "Detailed view" }),
      "lucide-eye-closed",
    );
  });
});
