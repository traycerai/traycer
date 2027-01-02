import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import { PhoneEnvironmentPicker } from "@/components/settings/environments/environment-picker";
import { EnvironmentDirectory } from "@/components/settings/environments/environment-directory";
import { EnvironmentOptions } from "@/components/settings/environments/environment-options";
import { SettingsMasterDetail } from "@/components/settings/settings-master-detail";
import { TooltipProvider } from "@/components/ui/tooltip";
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

function Manage() {
  const [selectedId, select] = useState("personal");
  const groups = [true, false].map((personal) => {
    const id = personal ? "personal" : "team";
    const name = personal ? "Personal" : "acme";
    const rows = (personal ? ["Default"] : ["Default", "Production"]).map(
      (label, index) => {
        const home = {
          ...choices[0],
          id: index ? label : id,
          name: label,
          personal,
          owner: name,
          ownerId: id,
          isDefault: index === 0,
        };
        return {
          id: home.id,
          name: home.name,
          isDefault: home.isDefault,
          description: personal
            ? "Only you · This computer"
            : "4 people · 2 computers",
          detail: null,
          actions: (
            <EnvironmentOptions
              home={home}
              onSettings={() => select(home.id)}
              onMembers={null}
              onDelete={null}
            />
          ),
        };
      },
    );
    return {
      ownerId: id,
      name,
      personal,
      rows,
      createAction: null,
      outside: null,
    };
  });
  return (
    <TooltipProvider>
      <main className="w-3/5 px-5">
        <SettingsMasterDetail
          railSize="default"
          railLabel="Environments"
          mobileSelect={null}
          phoneDetailHidden={false}
          rail={
            <div className="px-2.5">
              <EnvironmentDirectory
                location={null}
                computerRow={null}
                selectedId={selectedId}
                groups={groups}
                onSelect={select}
              />
            </div>
          }
        >
          {selectedId}
        </SettingsMasterDetail>
      </main>
    </TooltipProvider>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  location.search === "?manage" ? <Manage /> : <Fixture />,
);
