// Asks every tub for a page all the time, and holds each answer that failed or came late against what Docker says
// restarted at that moment.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { createInterface } from 'node:readline';
import { say, until, wait } from './run.mjs';

const EVERY = 100;
/** When a visitor gives up, and from when an answer that did come is a stall. */
const TIMEOUT = 2000, SLOW = 500;
/** How long after its container started a tub may still be starting itself. */
const STARTING = 3000;
/** The signals that end a container, and how long before its end the first of them can have come. */
const ENDING = ['9', '15'], GRACE = 15_000;
/** Docker notes a signal after it was sent. That was measured to take up to 2 ms on a machine with little to do. */
const NOTED = 20;
const time = (ms) => new Date(ms).toISOString().slice(11, 23);

/** When each container was down, from Docker's own events. */
export class Outages {
  #down = new Map();
  #told = new Map();

  watch() {
    const command = ['events', '--filter', 'type=container', '--format', '{{json .}}'];
    const events = spawn('docker', command, { stdio: ['ignore', 'pipe', 'inherit'] });
    createInterface({ input: events.stdout }).on('line', (line) => this.note(JSON.parse(line)));
    events.on('close', () => (this.ended = true));
    this.stop = () => events.kill();
    return this;
  }

  of(container) {
    if (!this.#down.has(container)) this.#down.set(container, []);
    return this.#down.get(container);
  }

  /** One of Docker's events. */
  note({ Action: action, Actor: { Attributes: { name, signal } }, timeNano }) {
    const at = timeNano / 1e6, outages = this.of(name), last = outages.at(-1);
    const isDown = last && last.up === undefined;
    // SIGKILL comes after a SIGTERM that did not do.
    if (action === 'kill' && ENDING.includes(signal) && !(this.#told.get(name) > at - GRACE)) this.#told.set(name, at);
    if ((action === 'die' || action === 'pause') && !isDown) {
      // It stops answering when it is told to stop, which is before it is gone.
      const told = action === 'die' ? this.#told.get(name) : undefined;
      outages.push({ from: (told > at - GRACE ? told : at) - NOTED });
    }
    if (action === 'start') this.#told.delete(name);
    if ((action === 'start' || action === 'unpause') && isDown) last.up = at;
  }
}

export class Visitors {
  /** By name: how to ask, what it takes to answer, and every answer. */
  all = new Map();
  /** When which of them may meet a restart. */
  #allowed = [];
  #step = '';

  constructor(outages) {
    this.outages = outages;
  }

  start() {
    this.timer = setInterval(() => { for (const visitor of this.all.values()) void this.#ask(visitor); }, EVERY);
    return this;
  }

  /**
   * `needs` are the containers without which there is no answer, by their whole names. Those in `taught` answer only once
   * the container `by` has told them what to do after they started.
   */
  add(name, { port, path = '/', host, body, needs, taught = [], by }) {
    const request = { host: '127.0.0.1', port, path, agent: false, headers: { ...(host ? { host } : {}), connection: 'close' } };
    this.all.set(name, { name, request, body, needs, taught, by, answers: [], streak: 0, last: Date.now(), gap: 0 });
  }

  async #ask(visitor) {
    const from = Date.now(), step = this.#step;
    visitor.gap = Math.max(visitor.gap, from - visitor.last);
    visitor.last = from;
    const failed = await new Promise((resolve) => {
      const req = http.get({ ...visitor.request, signal: AbortSignal.timeout(TIMEOUT) }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d)).on('error', (err) => resolve(err.message)).on('end', () => {
          const isRight = res.statusCode === 200 && text.trim() === visitor.body;
          resolve(isRight ? undefined : `${res.statusCode} ${JSON.stringify(text.slice(0, 80))}`);
        });
      });
      const isLate = (err) => ['AbortError', 'TimeoutError'].includes(err.name);
      req.on('error', (err) => resolve(isLate(err) ? `no answer in ${TIMEOUT} ms` : err.code || err.message));
    });
    const answer = { from, to: Date.now(), failed, step };
    answer.bad = failed ?? (answer.to - from > SLOW ? 'a stall' : undefined);
    visitor.answers.push(answer);
    visitor.streak = answer.bad ? 0 : visitor.streak + 1;
  }

  /** From now on every answer counts. */
  forget() {
    for (const visitor of this.all.values()) Object.assign(visitor, { answers: [], gap: 0 });
  }

  /** Until each of them had ten good answers in a row. */
  answer(names, limit) {
    const visitors = names.map((name) => this.all.get(name));
    for (const visitor of visitors) visitor.streak = 0;
    return until(`${names.join(', ')} answer`, limit, () => visitors.every((v) => v.streak >= 10), 50);
  }

  /** These may meet restarts, until `end` is called. */
  allow(names) {
    for (const name of names) assert.ok(this.all.has(name), name);
    const window = { names, from: Date.now(), to: Infinity };
    this.#allowed.push(window);
    return { end: () => (window.to = Date.now()) };
  }

  /** Has `act` restart what these ask. It is over, and all of them answer again, within `limit` seconds, which it returns. */
  async restart(names, limit, act) {
    const window = this.allow(names), began = Date.now();
    let late;
    await Promise.race([
      act().then(() => this.answer(names, limit)),
      new Promise((_, reject) => {
        late = setTimeout(() => {
          const silent = names.filter((name) => this.all.get(name).streak < 10);
          reject(Error(`not over within ${limit} s${silent.length ? `, and these don't answer: ${silent.join(', ')}` : ''}`));
        }, limit * 1000);
      }),
    ]).finally(() => clearTimeout(late));
    window.end();
    return Math.round((Date.now() - began) / 1000);
  }

  /** The restarts of what a visitor needs. */
  #outagesOf({ needs, taught, by }) {
    const own = needs.flatMap((container) => this.outages.of(container).map((o) => ({ container, ...o })));
    for (const outage of own) {
      if (!taught.includes(outage.container) || !outage.up) continue;
      // Its teacher went down before it can have learnt anything.
      const teacher = this.outages.of(by).find((o) => o.from <= outage.up + STARTING && !(o.up <= outage.up));
      if (teacher && !this.#hasWorked(outage, teacher.from)) outage.up = teacher.up;
    }
    return own;
  }

  /** Whether anyone got an answer through a container between its start and `end`, so that it had been taught. */
  #hasWorked({ container, up }, end) {
    const users = [...this.all.values()].filter((visitor) => visitor.taught.includes(container));
    return users.some(({ answers }) => answers.some((a) => !a.bad && a.from >= up && a.to <= end));
  }

  #isExcused({ name }, outages, { from, to }) {
    if (!this.#allowed.some((w) => w.names.includes(name) && from <= w.to && to >= w.from)) return false;
    return outages.some((o) => to >= o.from && from <= (o.up ?? Infinity) + STARTING);
  }

  /**
   * Throws for each bad answer that no restart of its own explains, unless everyone was asked all the time, and when
   * something that is needed is still down: that would explain every bad answer to come.
   */
  check() {
    assert.ok(!this.outages.ended, "Docker's events ended, so the lab can't tell what restarted");
    assert.ok(this.all.size, 'nothing is asked');
    const wrong = [], down = new Set();
    for (const visitor of this.all.values()) {
      const gap = Math.max(visitor.gap, Date.now() - visitor.last);
      assert.ok(gap < SLOW, `${visitor.name} was not asked for ${gap} ms, so the lab can't tell whether it answered`);
      const outages = this.#outagesOf(visitor);
      for (const { container, up } of outages) if (up === undefined) down.add(container);
      const unexcused = visitor.answers.filter((answer) => answer.bad && !this.#isExcused(visitor, outages, answer));
      wrong.push(...unexcused.map((answer) => this.#describe(visitor, answer)));
    }
    if (wrong.length) throw Error(`${wrong.length} requests failed or stalled that may not:\n  ${wrong.slice(0, 40).join('\n  ')}`);
    assert.deepEqual([...down], [], 'these are still down');
  }

  #describe(visitor, { from, to, bad, step }) {
    const [near] = this.#outagesOf(visitor).sort((a, b) => Math.abs(a.from - from) - Math.abs(b.from - from));
    const down = near && `${near.container} was down from ${time(near.from)} to ${near.up ? time(near.up) : 'now'}`;
    const restart = down ?? 'nothing it needs restarted';
    return `${time(from)} ${visitor.name}: ${bad} (${to - from} ms), during: ${step}; ${restart}`;
  }

  /** `act` with every request answered in time. */
  async steady(step, act) {
    this.step(step);
    const result = await act();
    await this.settle();
    return result;
  }

  /** Checks once what is on its way has come. */
  async settle() {
    await wait(TIMEOUT + 500);
    this.check();
  }

  step(step) {
    this.#step = step;
    say(step);
  }

  /** Checks a last time, says how it went, and stops. */
  async finish(what) {
    await this.report(what);
    clearInterval(this.timer);
  }

  /** Checks, says how it went, and counts anew. */
  async report(what) {
    await this.settle();
    console.log(`${what}:`);
    for (const visitor of this.all.values()) {
      const bad = visitor.answers.filter((a) => a.bad), took = visitor.answers.filter((a) => !a.bad).map((a) => a.to - a.from);
      const outages = this.#outagesOf(visitor);
      // How long after its container was back a bad answer was still asked for.
      const after = ({ from, to }) => Math.min(...outages.filter((o) => to >= o.from).map((o) => from - (o.up ?? Infinity)));
      const latest = Math.round(Math.max(0, ...bad.map(after)));
      console.log(`  ${visitor.name}: ${took.length} good answers, the slowest in ${Math.max(...took)} ms; ` +
        `${bad.length} bad ones${bad.length ? `, all in a restart of its own or up to ${latest} ms after it` : ''}`);
    }
    this.forget();
  }
}
