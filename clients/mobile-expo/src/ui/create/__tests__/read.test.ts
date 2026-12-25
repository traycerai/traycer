import { expect, it, vi } from "vitest";
import { HostRead } from "../read";
import { fakeRemote } from "./fake-remote";

const leaving = vi.hoisted(() => new Set<() => void>());
vi.mock("../../auth/account-scope", () => ({
  onAccountLeft: (forget: () => void) => leaving.add(forget),
}));

const question = { workspacePath: "/work/app", includeRemote: true };
const answer = () => ({
  branches: [{ name: "main", isCurrent: true, isRemoteOnly: false }],
  uncommittedFileCount: 0,
});

it("keeps nothing for the next person on the same computer", async () => {
  const { remote, sendUnary } = fakeRemote(7);
  const read = new HostRead("worktree.listBranches", undefined);
  const key = HostRead.key(remote, question);
  sendUnary.mockResolvedValueOnce(answer());
  await read.load(remote, question);
  expect(read.read(key).data).toEqual(answer());

  let late: (value: unknown) => void = () => undefined;
  sendUnary.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
  const asked = read.load(remote, question);
  for (const forget of leaving) forget();
  expect(read.read(key).data).toBeNull();
  late(answer());
  await asked;
  expect(read.read(key).data).toBeNull();
});

it("gives back the same answer while nothing in it changed", async () => {
  const { remote, sendUnary } = fakeRemote(7);
  const read = new HostRead("worktree.listBranches", undefined);
  const key = HostRead.key(remote, question);
  sendUnary.mockImplementation(async () => answer());
  await read.load(remote, question);
  const first = read.read(key).data;
  await read.load(remote, question);
  expect(read.read(key).data).toBe(first);
});
