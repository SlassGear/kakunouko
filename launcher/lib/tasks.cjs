// The one list of what the launcher does for all tools. Work on the shared folders goes one after another.
const { EventEmitter } = require('node:events');

const KEEP = 30;

class Tasks extends EventEmitter {
  constructor() {
    super();
    this.list = [];
    this.next = 1;
    this.last = Promise.resolve();
  }

  /** `job(signal, progress)`; a rejection with the key `cancelled` is no failure. Nobody can cancel a `fixed` one. */
  run({ app, name, feature, queued = true, fixed = false }, job) {
    const stop = new AbortController();
    const task = { id: this.next++, app, name, feature, state: queued ? 'queued' : 'running', progress: null, stopping: false, fixed, stop };
    this.list = [task, ...this.list].filter((t, i) => i < KEEP || ['queued', 'running'].includes(t.state));
    this.emit('change');
    const change = fields => { Object.assign(task, fields); this.emit('change'); };
    const work = async () => {
      try {
        if (stop.signal.aborted) throw Object.assign(new Error('cancelled'), { key: 'cancelled' });
        change({ state: 'running' });
        const result = await job(stop.signal, progress => change({ progress }));
        change({ state: 'done', progress: null });
        return result;
      } catch (error) {
        const problem = { key: error.key ?? 'internal', detail: String(error.message ?? error), values: error.values ?? {} };
        change({ state: problem.key === 'cancelled' ? 'cancelled' : 'failed', progress: null, problem });
        throw error;
      }
    };
    if (!queued) return work();
    const result = this.last.then(work);
    this.last = result.catch(() => {});
    return result;
  }

  cancel(id) {
    const task = this.list.find(t => t.id === id && ['queued', 'running'].includes(t.state));
    if (!task || task.fixed) return;
    if (task.state === 'queued') Object.assign(task, { state: 'cancelled', problem: { key: 'cancelled', detail: 'cancelled', values: {} } }); // It never began.
    else task.stopping = true;
    task.stop.abort();
    this.emit('change');
    this.emit('cancel', task);
  }

  active(app) {
    return this.list.filter(t => ['queued', 'running'].includes(t.state) && (!app || t.app === app));
  }

  clear() {
    this.list = this.active();
    this.emit('change');
  }

  toJSON() {
    return this.list.map(({ stop, ...task }) => task);
  }
}

module.exports = { Tasks };
