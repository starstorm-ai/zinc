import type { WakeScheduler } from "@any-harness/execution-engine";

export class NodeWakeScheduler implements WakeScheduler {
  schedule(at: string, task: () => void): void {
    const delay = Math.max(0, new Date(at).getTime() - Date.now());
    const timer = setTimeout(task, delay);
    timer.unref?.();
  }
}
