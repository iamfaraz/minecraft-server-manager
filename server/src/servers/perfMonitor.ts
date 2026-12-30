/** The running performance monitor (see perf.ts), wired to the manager and the Bedrock Bridge. */
import { bridgeCanMeasure, bridgePerf } from '../inventory/bedrock.js';
import { manager } from './manager.js';
import { PerfMonitor } from './perf.js';

export const perf = new PerfMonitor(() => [...manager.instances.values()], { bridgeReady: bridgeCanMeasure, bridgePerf });

export async function startPerf(): Promise<void> {
  for (const inst of manager.instances.values()) await perf.load(inst);
  perf.start();
}
