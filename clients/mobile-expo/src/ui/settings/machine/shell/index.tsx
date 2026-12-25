import { Page, Pending } from "../../controls";
import { useSettings } from "../../frame";
import { ComputerShell } from "./computer";
import { EnvironmentShell } from "./environment";

export { HostVariables } from "./host";

export function ShellPanel() {
  const { environments } = useSettings();
  const { selected } = environments;
  if (selected === null)
    return (
      <Page>
        <Pending
          label="variables and shells"
          reading={{
            failed: environments.state === "failed",
            refresh: async () => environments.retry(),
          }}
        />
      </Page>
    );
  return selected.kind === "local" ? (
    <Page>
      <ComputerShell
        key={selected.id}
        target={{ hostId: selected.id, name: selected.label, away: false }}
      />
    </Page>
  ) : (
    <EnvironmentShell key={selected.id} environment={selected} />
  );
}
