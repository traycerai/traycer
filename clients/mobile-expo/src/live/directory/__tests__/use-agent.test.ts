import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { describe, expect, it, vi } from "vitest";
import { agentNamed } from "../use-agent";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);
// Vitest finds no named export on the app's stub, so this loads the icons.
vi.mock(
  "lucide-react",
  () =>
    import(
      "../../../../../gui-app/node_modules/lucide-react/dist/esm/lucide-react.mjs" as string
    ),
);

function chat(id: string): ChatProjection {
  return {
    id,
    title: id,
    parentId: null,
    createdAt: 1,
    updatedAt: 1,
    userId: "me",
    ownedByViewer: true,
    hostId: "host",
    isTitleEditedByUser: false,
    docResident: null,
    settings: null,
    archivedAt: null,
    pendingMove: false,
  };
}

const IDS = ["abc", "abcd-one", "abce-two", "abce-three"];
const chats = {
  byId: Object.fromEntries(IDS.map((id) => [id, chat(id)])),
  allIds: IDS,
};

describe("agentNamed", () => {
  it.each([
    ["an exact id, however short", "abc", "abc"],
    ["a unique start of four", "abcd", "abcd-one"],
    ["a longer unique start", "abce-th", "abce-three"],
    ["an ambiguous start", "abce", null],
    ["a start shorter than four", "ab", null],
    ["an unknown id", "zzzz", null],
    ["a name every object has", "constructor", null],
  ])("answers %s", (_name, reference, id) => {
    expect(agentNamed(chats, reference)?.id ?? null).toBe(id);
  });
});
