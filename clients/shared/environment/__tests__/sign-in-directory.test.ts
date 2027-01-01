import { expect, it } from "vitest";
import { authenticatedUserResponseRecordV300 } from "@traycer/protocol/auth/registry";
import { authenticatedUser31Schema } from "@traycer/protocol/environment/multi-environment";
import {
  directory,
  user30Bytes,
  user31Bytes,
} from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { readSignInDirectory } from "../sign-in-directory";

const oldUser = (): AuthenticatedUser =>
  authenticatedUserResponseRecordV300.schema.parse(JSON.parse(user30Bytes));
const modernUser = () =>
  authenticatedUser31Schema.parse(JSON.parse(user31Bytes));
const attach = (user: AuthenticatedUser, wire: unknown): AuthenticatedUser =>
  Object.assign({}, user, {
    environments: { ...user.environments, directory: wire },
  });
const page = (authorized: unknown[], nextCursor: string | null) => ({
  ...directory,
  authorized,
  nextCursor,
});

it("leaves 3.0 unchanged and keeps actingAs and known rights in 3.1", () => {
  const old = oldUser();
  expect(readSignInDirectory(old)).toEqual(old);
  const modern = modernUser();
  const wire = {
    ...directory,
    authorized: [
      { ...directory.authorized[0], capabilities: ["read", "futureRight"] },
    ],
  };
  const result = readSignInDirectory(attach(modern, wire));
  expect(result?.actingAs).toEqual(modern.actingAs);
  expect(result?.environments.directory?.authorized[0]?.capabilities).toEqual([
    "read",
  ]);
});

it("removes stale defaults for a complete empty page and retains them for a partial page", () => {
  const base = modernUser();
  expect(
    readSignInDirectory(attach(base, page([], null)))?.environments.teams,
  ).toEqual([]);
  const partial = readSignInDirectory(attach(base, page([], "next")));
  expect(partial?.environments.teams).toEqual(base.environments.teams);
  expect(partial?.environments.directory?.nextCursor).toBe("next");
});

it("rejects sibling-only and mismatched-owner pages as defaults", () => {
  const base = modernUser();
  const seed = directory.authorized[0];
  const sibling = {
    ...seed,
    isDefault: false,
  };
  expect(
    readSignInDirectory(attach(base, page([sibling], null)))?.environments
      .teams,
  ).toEqual([]);
  const mismatch = {
    ...seed,
    owner: { kind: "team" as const, teamId: "other-team" },
  };
  expect(
    readSignInDirectory(attach(base, page([mismatch], null)))?.environments
      .teams,
  ).toEqual([]);
});

it("fails closed for malformed pages and duplicate ids", () => {
  const base = modernUser();
  expect(readSignInDirectory(attach(base, { nope: true }))).toBeNull();
  const entry = directory.authorized[0];
  expect(
    readSignInDirectory(attach(base, page([entry, entry], null))),
  ).toBeNull();
});
