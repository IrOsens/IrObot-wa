import { AsyncLocalStorage } from 'node:async_hooks';

// Progress for long commands is shown as reactions on the command message itself instead of a
// "⏳ …" message that keeps getting edited: 🤔 while waiting, 1️⃣…🔟 as work moves on, ✅ when
// done (❌ when it failed; the error text is still sent as a message).

export const PROGRESS_REACTIONS = Object.freeze({
  think: '🤔',
  done: '✅',
  fail: '❌',
  steps: Object.freeze(['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'])
});

// Too many reaction changes in a burst look jittery and may be rate limited; steps that arrive
// faster than this are skipped (the next one catches up). The final ✅/❌ is never skipped.
const MIN_STEP_INTERVAL_MS = 1200;

const store = new AsyncLocalStorage();

// percent (0–100) -> step 1..10; 0 % still shows 1️⃣ so the user sees work started.
export function progressStep(percent) {
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  return Math.min(10, Math.max(1, Math.ceil(value / 10)));
}

export class CommandProgress {
  // react(emoji) sends the reaction; errors are swallowed so a failed reaction never fails the command.
  constructor(react, { now = () => Date.now(), minIntervalMs = MIN_STEP_INTERVAL_MS } = {}) {
    this.reactFn = react;
    this.now = now;
    this.minIntervalMs = minIntervalMs;
    this.step = 0;
    this.lastAt = 0;
    this.state = 'idle'; // idle | running | done | failed
    this.queue = Promise.resolve();
  }

  react(emoji) {
    this.queue = this.queue.then(() => this.reactFn(emoji)).catch(() => {});
    return this.queue;
  }

  start() {
    if (this.state !== 'idle') return this.queue;
    this.state = 'running';
    this.lastAt = this.now();
    return this.react(PROGRESS_REACTIONS.think);
  }

  // Show progress as a percent (0–100). Only moves forward.
  update(percent) {
    if (this.state === 'idle') this.start();
    if (this.state !== 'running') return this.queue;
    const step = progressStep(percent);
    if (step <= this.step) return this.queue;
    const now = this.now();
    if (this.step && now - this.lastAt < this.minIntervalMs) return this.queue;
    this.step = step;
    this.lastAt = now;
    return this.react(PROGRESS_REACTIONS.steps[step - 1]);
  }

  // One step further, for work made of a few coarse phases (search, download, convert…).
  advance(steps = 1) {
    return this.update(Math.min(100, (this.step + steps) * 10));
  }

  done() {
    if (this.state === 'done' || this.state === 'failed') return this.queue;
    this.state = 'done';
    return this.react(PROGRESS_REACTIONS.done);
  }

  fail() {
    if (this.state === 'done' || this.state === 'failed') return this.queue;
    this.state = 'failed';
    return this.react(PROGRESS_REACTIONS.fail);
  }
}

// Runs fn with a progress tracker bound to it; code below it reports through currentProgress().
// Success ends with ✅ unless something already marked it failed; a throw ends with ❌.
export async function runWithProgress(react, fn, options) {
  const progress = new CommandProgress(react, options);
  return store.run(progress, async () => {
    progress.start();
    try {
      const result = await fn(progress);
      await progress.done();
      return result;
    } catch (error) {
      await progress.fail();
      throw error;
    }
  });
}

// The tracker of the command being run, or a no-op one outside a tracked command.
export function currentProgress() {
  return store.getStore() || NOOP;
}

const NOOP = Object.freeze({
  start: () => Promise.resolve(),
  update: () => Promise.resolve(),
  advance: () => Promise.resolve(),
  done: () => Promise.resolve(),
  fail: () => Promise.resolve(),
  state: 'idle'
});
