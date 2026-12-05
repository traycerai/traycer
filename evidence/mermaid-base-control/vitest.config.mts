import base from "../../clients/gui-app/vitest.config";
import { fileURLToPath } from "node:url";
export default {
  ...base,
  root: fileURLToPath(new URL("../../clients/gui-app/", import.meta.url)),
  server: {
    ...base.server,
    fs: {
      ...base.server?.fs,
      allow: [
        ...(base.server?.fs?.allow ?? []),
        fileURLToPath(new URL("../../", import.meta.url)),
        fileURLToPath(
          new URL(
            "../../../t1-editor-document-swap/node_modules/",
            import.meta.url,
          ),
        ),
      ],
    },
  },
  test: {
    ...base.test,
    silent: false,
    include: ["../../.test-tmp/control/mermaid-post-commit-latch.test.tsx"],
  },
};
