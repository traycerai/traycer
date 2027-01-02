import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import { PhoneEnvironmentPicker } from "@/components/settings/environments/environment-picker";
import "@/index.css";

const owner = "worldwidemobiledevelopmentandengineering";
const choices: JoinedEnvironment[] = ["Engineering 1", "Engineering 2"].map(
  (name) => ({
    id: name,
    owner,
    ownerId: "team",
    ownerCount: 2,
    name,
    generation: "1",
    personal: false,
    isDefault: false,
    everyone: false,
    role: "Viewer",
    capabilities: ["read"],
  }),
);

export function Fixture() {
  const [selected, setSelected] = useState(choices[0]);
  return (
    <main className="px-4">
      <PhoneEnvironmentPicker
        selected={selected}
        computer="This computer"
        groups={[
          {
            id: "team",
            personal: false,
            name: owner,
            directoryRevision: "1",
            choices,
          },
        ]}
        onSelect={(id) => {
          const home = choices.find((row) => row.id === id);
          if (!home) throw new Error("Unknown environment");
          setSelected(home);
          return { kind: "team", environmentId: id };
        }}
      />
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(<Fixture />);
