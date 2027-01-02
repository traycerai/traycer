import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { NewEnvironmentDialog } from "@/components/settings/environments/new-environment-dialog";
import { createPageQueryClient } from "./page-query-client";
import "@/index.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing root");
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <NewEnvironmentDialog
      owner="Engineering"
      onClose={() => undefined}
      session={{
        sessionId: "create",
        choices: {
          creator: { id: "creator", name: "Alex", role: "Editor" },
          people: [
            {
              id: "viewer",
              name: "AlexandraMontgomeryEngineeringPlatformGroup",
              role: "Viewer",
            },
          ],
          canLimit: false,
          copyFrom: null,
          fromDefault: null,
          prepare: () => Promise.reject(new Error("Unexpected preview")),
        },
        saving: false,
        submit: () => undefined,
      }}
    />
  </QueryClientProvider>,
);
