import { expect, it } from "vitest";
import { replacePlainTerminalState } from "@/lib/terminals/plain-terminal-authority";
import { independentRows } from "../independent";
import { durable, listed } from "./fixtures";

const sessions = [
  listed("plain", {}),
  listed("in-a-task", { scope: { kind: "epic", epicId: "task" } }),
  listed("ended", { status: "exited" }),
  listed("agent", { sessionKind: "terminal-agent" }),
  listed("setup", { lifecycleOwner: "manager" }),
  listed("awake", { lifecycleOwner: "registry" }),
  // A durable terminal the manager also claims must still show once.
  listed("asleep", { lifecycleOwner: "manager" }),
];
const collection = replacePlainTerminalState(undefined, {
  coverage: "complete-local",
  scope: { kind: "independent" },
  terminals: [
    durable("host", "awake", "running"),
    durable("host", "asleep", "dormant"),
  ],
});
const rows = (capability: "unknown" | "legacy" | "capable") =>
  independentRows({ hostId: "host", capability, listed: sessions, collection });

it("shows nothing until it knows what the computer can do", () => {
  expect(rows("unknown")).toEqual([]);
});

it("lists only running, task-less plain terminals of an older computer", () => {
  expect(rows("legacy").map((row) => row.session.sessionId)).toEqual([
    "plain",
    "setup",
    "awake",
    "asleep",
  ]);
  expect(rows("legacy").every((row) => !row.durable)).toBe(true);
});

it("shows durable terminals once, beside the ones the computer runs itself", () => {
  expect(
    rows("capable").map((row) => [row.session.sessionId, row.durable]),
  ).toEqual([
    ["setup", false],
    ["asleep", true],
    ["awake", true],
  ]);
});

it("shows where a running terminal is now and where a sleeping one started", () => {
  const [, asleep, awake] = rows("capable");
  expect(awake).toMatchObject({
    runtimeStatus: "running",
    session: { cwd: "/work/live", activeProcessName: "vim" },
  });
  expect(asleep).toMatchObject({
    runtimeStatus: "dormant",
    session: { cwd: "/work/launch", activeProcessName: null },
  });
});
