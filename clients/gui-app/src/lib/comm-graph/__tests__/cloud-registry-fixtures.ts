import {
  acquireCommGraphCloudSubscription,
  type CommGraphCloudSubscriptionClaim,
  type CommGraphCloudTask,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { cloudPagePorts } from "./cloud-page-ports";

export function acquirePagedCloudSubscription(
  task: CommGraphCloudTask,
  claim: CommGraphCloudSubscriptionClaim,
  opener: CommGraphCloudSubscriptionOpener,
  hosts: ReadonlyArray<string>,
): void {
  acquireCommGraphCloudSubscription(task, claim, cloudPagePorts(opener), hosts);
}
