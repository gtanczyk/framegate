import { getGcpServiceAccountSecret, getGpuConfig } from '../storage/store';
import { deleteGcpGpuInstance } from './computeClient';

/**
 * Deletes a run's VM from outside. The startup script ends with `shutdown -h now`, which
 * only STOPS a VM (TERMINATED state, boot disk kept); instanceTerminationAction=DELETE
 * applies to Spot preemption and maxRunDuration, not to a guest shutdown. Without this,
 * every successful run left a stopped VM and its disk behind. Best effort: never throws.
 */
export async function deleteRunVmBestEffort(vmInstanceName: string | undefined, zone?: string): Promise<void> {
  if (!vmInstanceName) return;
  try {
    const [config, saSecret] = await Promise.all([getGpuConfig(), getGcpServiceAccountSecret()]);
    if (config.mode !== 'gcp' || !saSecret || !config.gcpProjectId) return;
    await deleteGcpGpuInstance({ config, serviceAccountRaw: saSecret, instanceName: vmInstanceName, zone });
  } catch (err) {
    console.warn(
      `[FrameGate] Could not delete VM ${vmInstanceName}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}
