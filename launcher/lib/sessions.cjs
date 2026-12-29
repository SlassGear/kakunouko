// One kakunouko process per tool, as a visitor: what a tool said about itself stays as it is.
// An open process keeps other tools from moving shared folders, so idle ones are closed.
const IDLE = 10_000;
/** Tasks that replace, move or remove shared files. */
const ALONE = ['repair', 'locations.move', 'clean'];

class Sessions {
  /** `open(app)` resolves to a Kit. */
  constructor(open, idle = IDLE) {
    this.open = open;
    this.idle = idle;
    this.all = new Map(); // The one for the next call of each app.
    this.live = new Set(); // Also those that only finish their calls.
    this.gate = null; // While one task needs the shared folders for itself.
  }

  async call(app, method, params, options) {
    return this.#use(app, kit => kit.call(method, params, options));
  }

  /** Keeps the session of `app` open while `action` runs, which may call it. */
  async hold(app, action) {
    return this.#use(app, async (_kit, session) => {
      session.held++;
      try {
        return await action();
      } finally {
        session.held--;
      }
    });
  }

  async #use(app, action) {
    // Who holds the gate waits for a held session, so that one must be able to finish.
    while (this.gate && this.gate.app !== app && !this.all.get(app)?.held) await this.gate.done;
    let session = this.all.get(app);
    if (!session) {
      session = { app, kit: this.open(app), calls: 0, held: 0, timer: null, waiting: [] };
      this.all.set(app, session);
      this.live.add(session);
    }
    clearTimeout(session.timer);
    session.calls++;
    let kit = null;
    try {
      kit = await session.kit;
      return await action(kit, session);
    } catch (error) {
      if (!kit || error.key === 'kit.gone') { // The next call starts another.
        this.#forget(session);
        this.live.delete(session);
      }
      throw error;
    } finally {
      session.calls--;
      if (!session.calls) {
        for (const resolve of session.waiting.splice(0)) resolve();
        if (this.all.get(app) === session) session.timer = setTimeout(() => this.#close(session), this.idle);
      }
    }
  }

  /** Runs `action` while no other session is open. Moving and removing need that. */
  async alone(app, action) {
    while (this.gate) await this.gate.done;
    let end;
    this.gate = { app, done: new Promise(resolve => { end = resolve; }) };
    try {
      await Promise.all([...this.live].filter(session => session !== this.all.get(app)).map(session => this.#finish(session)));
      return await action();
    } finally {
      this.gate = null;
      end();
    }
  }

  /** Unfinished work stops; downloads continue next time. */
  async closeAll() {
    await Promise.all([...this.live].map(session => this.#close(session)));
  }

  /** After an update the tool has another lock. Calls in progress still get their answer. */
  async renew(app) {
    const session = this.all.get(app);
    if (!session) return;
    this.#forget(session);
    await this.#finish(session);
  }

  async #finish(session) {
    while (session.calls) await new Promise(resolve => session.waiting.push(resolve));
    await this.#close(session);
  }

  #forget(session) {
    clearTimeout(session.timer);
    if (this.all.get(session.app) === session) this.all.delete(session.app);
  }

  async #close(session) {
    this.#forget(session);
    const kit = await session.kit.catch(() => null);
    await kit?.close();
    this.live.delete(session);
  }
}

module.exports = { Sessions, ALONE };
