type PendingRenderJob = {
  priority: number;
  start: () => void;
  cancelled: boolean;
};

const MAX_CONCURRENT_RENDERS = 1;

let activeRenders = 0;
const pendingJobs: PendingRenderJob[] = [];

function pumpQueue() {
  while (activeRenders < MAX_CONCURRENT_RENDERS && pendingJobs.length > 0) {
    // Pick highest priority (lowest number); for ties, pick most recently added (LIFO)
    // so rapid scrolling renders the current destination page before stale ones.
    let bestIdx = -1;
    let bestPriority = Infinity;
    for (let i = pendingJobs.length - 1; i >= 0; i--) {
      const job = pendingJobs[i];
      if (job.cancelled) {
        pendingJobs.splice(i, 1);
        continue;
      }
      if (job.priority < bestPriority) {
        bestPriority = job.priority;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;

    const [nextJob] = pendingJobs.splice(bestIdx, 1);
    if (!nextJob || nextJob.cancelled) continue;

    activeRenders += 1;
    nextJob.start();
  }
}

/**
 * Schedules a PDF.js render task with priority (0 = visible page, 1 = prefetch, 2 = thumbnail).
 * Returns a cancel function that prevents queued jobs from starting.
 */
export function schedulePdfRender(
  priority: number,
  task: () => Promise<void>
): () => void {
  const job: PendingRenderJob = {
    priority,
    cancelled: false,
    start: () => {
      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          activeRenders = Math.max(0, activeRenders - 1);
          pumpQueue();
        });
    },
  };

  pendingJobs.push(job);
  pumpQueue();

  return () => {
    job.cancelled = true;
    const idx = pendingJobs.indexOf(job);
    if (idx !== -1) {
      pendingJobs.splice(idx, 1);
    }
  };
}
