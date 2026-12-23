import { useConnectorServices } from "@/hooks/environment/use-connector-services";

/** A mounted connector-services read of another environment, as a second open page would hold. */
export function EnvironmentBPerson() {
  const services = useConnectorServices("env-b");
  const github = services.data?.connectors.find(
    (connector) => "github" in connector,
  );
  if (!github) return null;
  const { personLinked, selectionVersion } = github.github;
  return (
    <p data-testid="env-b-person">
      {personLinked ? "linked" : "unlinked"} {selectionVersion}
    </p>
  );
}

/** Whether env-a's connector-services view is allowed, as this page's own read sees it. */
export function EnvironmentAViewAllowed() {
  const services = useConnectorServices("env-a");
  return (
    <p data-testid="env-a-view">
      {services.isViewAllowed() ? "allowed" : "refused"}
    </p>
  );
}
