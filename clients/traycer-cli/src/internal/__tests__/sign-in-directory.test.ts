import { expect, it } from "vitest";
import { authenticatedUser31Schema } from "@traycer/protocol/environment/multi-environment";
import {
  directory,
  user31Bytes,
} from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { describeSignInEnvironments } from "../sign-in-environments";

it("keeps only an authorized Personal Default and does not promote a sibling", () => {
  const personalId = "env_00000000000000000000000011";
  const siblingId = "env_00000000000000000000000012";
  const parsed = authenticatedUser31Schema.parse(JSON.parse(user31Bytes));
  const user = authenticatedUser31Schema.parse({
    ...parsed,
    environments: { personal: personalId, teams: [] },
  });
  const expected = [
    {
      environmentId: personalId,
      ownerKind: "user",
      ownerId: user.user.id,
      label: "Personal",
    },
  ];
  expect(describeSignInEnvironments(user)).toEqual(expected);

  const personalEntry = {
    ...directory.authorized[0],
    environmentId: personalId,
    owner: { kind: "personal" as const, userId: user.user.id },
    isDefault: true,
    audience: "personal" as const,
  };
  const siblingEntry = {
    ...personalEntry,
    environmentId: siblingId,
    isDefault: false,
  };
  const withSibling = authenticatedUser31Schema.parse({
    ...user,
    environments: {
      ...user.environments,
      directory: { ...directory, authorized: [siblingEntry, personalEntry] },
    },
  });
  expect(describeSignInEnvironments(withSibling)).toEqual(expected);
  const siblingOnly = authenticatedUser31Schema.parse({
    ...user,
    environments: {
      ...user.environments,
      directory: { ...directory, authorized: [siblingEntry] },
    },
  });
  expect(describeSignInEnvironments(siblingOnly)).toEqual([]);
});
