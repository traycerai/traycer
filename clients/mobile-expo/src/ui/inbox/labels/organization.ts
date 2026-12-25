import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import { compareLabels } from "@/components/organization/label-order";
import type { ComputerClient } from "../../../client";
import {
  organizationOf as organizationHere,
  type Organization,
  type OrganizationFeed,
} from "../../../live/directory/organization";
import { createPlane } from "../../../live/directory/plane";

const sample: OrganizationFeed = {
  ...createPlane<Organization>(
    {
      supported: false,
      hostSupport: null,
      userId: "",
      catalog: null,
      taskLabels: {},
    },
    () => () => undefined,
  ),
  watchTasks: () => () => undefined,
  command: () =>
    Promise.reject(new Error("The sample workspace has no labels.")),
};

/** The person's labels. None in the sample workspace. */
export function organizationOf(computer: ComputerClient): OrganizationFeed {
  return computer.remote ? organizationHere(computer) : sample;
}

/** The person's own labels, by name. */
export function ownLabels({
  catalog,
  userId,
}: Organization): readonly LabelDefinition[] {
  return (catalog ?? [])
    .filter((label) => label.kind === "custom" && label.ownerId === userId)
    .sort(compareLabels(userId));
}
