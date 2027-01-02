import {
  ENV,
  environmentRow,
  makeSecret,
  mountSecretsPage,
  teamSource,
} from "./secrets-page-environment-test-support";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { useAuthStore } from "@/stores/auth/auth-store";

const previous = useAuthStore.getState();
afterEach(() => useAuthStore.setState(previous, true));

it("retains bulk selection, Domain limits and Remove for the only Default in a signed directory", async () => {
  const user = userEvent.setup();
  const owner = { kind: "team", teamId: "team-a" };
  const page = directoryPageSchema.parse({
    ...directory,
    authorized: [
      {
        ...directory.authorized[0],
        owner,
        role: "editor",
        capabilities: ["read", "readSettings", "changeSettings"],
      },
    ],
    owners: [{ ...directory.owners[0], owner, total: 1 }],
  });
  mountSecretsPage({
    source: teamSource("editor"),
    teamName: "Acme",
    capabilities: { bulkRemove: { max: 20 } },
    secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
    seed: () =>
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: {
          userId: "user-me",
          username: "Meera",
          directory: {
            ...page,
            authorized: [{ ...page.authorized[0], environmentId: ENV }],
          },
        },
      }),
  });
  const row = await environmentRow("API_KEY");
  expect(screen.getByRole("button", { name: "Select secrets" })).not.toBeNull();
  await user.click(within(row).getByTestId("secret-row-menu"));
  await screen.findByTestId("secret-row-domain-limits");
  expect(screen.getByTestId("secret-row-remove")).not.toBeNull();
});
