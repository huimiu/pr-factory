import fs from 'node:fs';
import path from 'node:path';

const EMPTY_STATE = {
  runs: [],
  events: [],
  nextDemoNumber: 1,
  processedDeliveries: {},
  watchTargets: [],
  removedSeedRepos: [],
  workflowSettings: null,
};

export function createStore({ dataDir }) {
  const statePath = path.join(dataDir, 'state.json');
  const eventsPath = path.join(dataDir, 'events.jsonl');
  let chain = Promise.resolve();

  fs.mkdirSync(dataDir, { recursive: true });

  function readState() {
    if (!fs.existsSync(statePath)) {
      return structuredClone(EMPTY_STATE);
    }
    const raw = fs.readFileSync(statePath, 'utf8');
    if (!raw.trim()) {
      return structuredClone(EMPTY_STATE);
    }
    const parsed = JSON.parse(raw);
    return {
      runs: parsed.runs ?? [],
      events: parsed.events ?? [],
      nextDemoNumber: parsed.nextDemoNumber ?? 1,
      processedDeliveries: parsed.processedDeliveries ?? {},
      watchTargets: parsed.watchTargets ?? [],
      removedSeedRepos: parsed.removedSeedRepos ?? [],
      workflowSettings: parsed.workflowSettings ?? null,
    };
  }

  function writeState(state) {
    const tmp = `${statePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, statePath);
  }

  function appendEventLine(event) {
    fs.appendFileSync(eventsPath, `${JSON.stringify(event)}\n`);
  }

  function withLock(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  return {
    dataDir,
    statePath,
    eventsPath,

    snapshot() {
      return readState();
    },

    listRuns() {
      return readState().runs;
    },

    getRun(id) {
      return readState().runs.find((run) => run.id === id) ?? null;
    },

    listEvents() {
      return readState().events;
    },

    listBlocked() {
      return readState().runs.filter((run) => run.blockedOnHuman);
    },

    mutate(mutator) {
      return withLock(() => {
        const state = readState();
        const result = mutator(state);
        writeState(state);
        return result;
      });
    },

    addEvent(state, event) {
      state.events.push(event);
      appendEventLine(event);
      return event;
    },

    nextDemoNumber() {
      return withLock(() => {
        const state = readState();
        const number = state.nextDemoNumber;
        state.nextDemoNumber = number + 1;
        writeState(state);
        return number;
      });
    },
  };
}
