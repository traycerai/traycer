/** Where a task's chats are drawn ahead of its own list of them. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, type StoreApi } from "zustand/vanilla";
import { ChatsAheadScope } from "@/components/epic-canvas/chats-ahead-scope";
import {
  coolAllEpics,
  rowAhead,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useChatsDrawnAhead } from "@/providers/open-chat-rows-context";
import type { OpeningTaskChats } from "@/stores/chats/opening-transcript";
import { chatsAheadOf } from "@/stores/epics/open-epic/chats-ahead";

const EPIC = "epic-ahead";
/** What their computer says of them. */
let word: StoreApi<OpeningTaskChats["word"]>;

function Surface({ name }: { readonly name: string }) {
  return (
    <ChatsAheadScope>
      <Drawn name={name} />
    </ChatsAheadScope>
  );
}
function Drawn({ name }: { readonly name: string }) {
  return (
    <p data-testid={name}>{useChatsDrawnAhead() ? "the chats" : "nothing"}</p>
  );
}

const draws = (name: string): string | null =>
  screen.getByTestId(name).textContent;

function surfaces(...names: readonly string[]) {
  return (
    <EpicSessionContext value={getOpenEpicRegistry().peek(EPIC)}>
      {names.map((name) => (
        <Surface key={name} name={name} />
      ))}
    </EpicSessionContext>
  );
}

beforeEach(() => {
  warmEpic(EPIC, []);
  word = createStore(() => "open");
  const ahead = chatsAheadOf(
    [
      rowAhead("bot", {}),
      rowAhead("away", { origin: "foreign", originHostId: "host-b" }),
    ],
    true,
    "viewer",
  );
  if (ahead === null) throw new Error("the rows are of one person");
  getOpenEpicRegistry()
    .peek(EPIC)
    ?.store.getState()
    .showChatsAhead(ahead, { word: word.getState, subscribe: word.subscribe });
});
afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("a task's chats ahead of its own list", () => {
  it("are drawn where a surface opens while their computer shows them", () => {
    const { rerender } = render(surfaces("panel"));
    expect(draws("panel")).toBe("the chats");
    rerender(surfaces("panel", "menu"));
    expect(draws("menu")).toBe("the chats");
  });

  it("only stay where they are once that computer was refused the task", () => {
    const { rerender } = render(surfaces("panel"));
    act(() => word.setState("questioned", true));
    rerender(surfaces("panel", "menu"));
    expect(draws("panel")).toBe("the chats");
    expect(draws("menu")).toBe("nothing");

    act(() => word.setState("ended", true));
    expect(draws("panel")).toBe("nothing");
  });
});
