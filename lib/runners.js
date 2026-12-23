function wait(ms) {
  if (!ms) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createDemoRunners({ delayMs = 1500 } = {}) {
  return {
    pickup: async (run) => {
      await wait(delayMs);
      return {
        note: `Picked up ${run.pr.repo}#${run.pr.number}: ${run.pr.title}`,
      };
    },
    implement: async (run) => {
      await wait(delayMs);
      return {
        note: `Wrote local demo implementation notes for ${run.pr.repo}#${run.pr.number}. No other repository was touched.`,
      };
    },
    review: async () => {
      await wait(delayMs);
      return {
        note: 'Review complete. Human approval is required before this run can finish.',
      };
    },
    finish: async () => {
      await wait(Math.min(delayMs, 800));
      return {
        note: 'Run finished. This factory does not merge pull requests.',
      };
    },
  };
}
