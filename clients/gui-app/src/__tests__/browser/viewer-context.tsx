import { useEffect, useState, type ReactNode } from "react";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { useHostBinding } from "@/lib/host";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";

/**
 * Gives the host runtime the signed-in person, which the task list's "Mine"
 * and its people icon are read against: without a request context the list
 * has no viewer.
 */
export function ViewerContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => {
      setReady(true);
    });
    const base = createAuthenticatedUserFixture(undefined);
    binding.hostClient.setRequestContext(
      createRendererContextFixture({
        bearerToken: "fixture",
        userOverrides: {
          user: { ...base.user, id: FIXTURE_ORGANIZATION_OWNER_ID },
        },
      }),
    );
    return unsubscribe;
  }, [binding]);
  return ready ? props.children : null;
}
