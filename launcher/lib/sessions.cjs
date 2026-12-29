// One kakunouko process per tool, as a visitor: what a tool said about itself stays as it is.
// An open process keeps other tools from moving shared folders, so idle ones are closed.
const IDLE = 10_000;

class Sessions {
  /** `open(app)` resolves to a Kit. */
  constructor(open, idle = IDLE) {
    this.open = open;
    this.idle = idle;
    this.all = new Map();
    this.gate = null; // While one task needs the shared folders for itself.
  }

  async call(app, method, params, options) {
    while (this.gate && this.gate.app !== app) await this.gate.done;
    let session = this.all.get(app);
    if (!session) {
      session = { kit: this.open(app), calls: 0, timer: null };
      this.all.set(app, session);
    }
    clearTimeout(session.timer);
    session.calls++;
    try {
      return await (await session.kit).call(method, params, options);
    } catch (error) {
      if (error.key === 'kit.gone' || !(await session.kit.catch(() => null))) this.#forget(app, session); // The next call starts another.
      throw error;
    } finally {
      session.calls--;
      if (!session.calls) {
        session.settled?.();
        if (this.all.get(app) === session) session.timer = setTimeout(() => this.#close(app, session), this.idle);
      }
    }
  }

  /** Runs `action` while no other session is open. Moving and removing need that. */
  async alone(app, action) {
    while (this.gate) await this.gate.done;
    let end;
    this.gate = { app, done: new Promise(resolve => { end = resolve; }) };
    try {
      await Promise.all([...this.all].filter(([other]) => other !== app).map(async ([other, session]) => {
        if (session.calls) await new Promise(resolve => { session.settled = resolve; });
        await this.#close(other, session);
      }));
      return await action();
    } finally {
      this.gate = null;
      end();
    }
  }

  /** Unfinished work stops; downloads continue next time. */
  async closeAll() {
    await Promise.all([...this.all].map(([app, session]) => this.#close(app, session)));
  }

  /** After an update the tool has another lock. */
  async renew(app) {
    const session = this.all.get(app);
    if (session) await this.#close(app, session);
  }

  #forget(app, session) {
    clearTimeout(session.timer);
    if (this.all.get(app) === session) this.all.delete(app);
  }

  async #close(app, session) {
    this.#forget(app, session);
    const kit = await session.kit.catch(() => null);
    await kit?.close();
  }
}

module.exports = { Sessions };
