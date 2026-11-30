import { defineConfig } from "vitest/config";

const repoRoot =
  "/home/hardikshingala/.traycer/epics/de3f492d-6684-46ac-aea6-741fb5604ee4/scratch/apps-cli/trees/t13-ab-tests-runs";

export default defineConfig({
  root: repoRoot,
  test: {
    projects: [
      {
        extends: `${repoRoot}/clients/gui-app/vitest.config.ts`,
        root: `${repoRoot}/clients/gui-app`,
        test: {
          name: "gui-app",
          sequence: { groupOrder: 1 },
          maxWorkers: 1,
          fileParallelism: false,
          include: [
            "src/components/settings/details/__tests__/secret-details-list-cache.test.ts",
            "src/components/settings/environment/__tests__/environment-mcp-servers.test.tsx",
            "src/components/settings/environment/__tests__/team-page-frame-rereads.test.tsx",
            "src/components/settings/environment/__tests__/team-secrets-and-permissions.test.tsx",
            "src/components/settings/move/__tests__/retrospective-session.test.tsx",
            "src/components/settings/secrets/__tests__/secret-row-removal.test.tsx",
            "src/components/settings/secrets/__tests__/secrets-personal-addressing.test.tsx",
          ],
        },
      },
      {
        extends: `${repoRoot}/clients/mobile/vitest.config.ts`,
        root: `${repoRoot}/clients/mobile`,
        test: {
          name: "mobile",
          sequence: { groupOrder: 2 },
          maxWorkers: 1,
          fileParallelism: false,
          include: ["__tests__/native-environment-transport.test.ts"],
        },
      },
      {
        extends: `${repoRoot}/clients/shared/vitest.config.ts`,
        root: `${repoRoot}/clients/shared`,
        test: {
          name: "shared",
          sequence: { groupOrder: 3 },
          maxWorkers: 1,
          fileParallelism: false,
          include: [
            "environment/__tests__/environment-cloud-redaction.test.ts",
            "environment/__tests__/environment-cloud.test.ts",
            "environment/__tests__/environment-review.test.ts",
            "environment/__tests__/environment-secrets-refusal.test.ts",
          ],
        },
      },
    ],
  },
});
