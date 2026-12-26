/** Decision 0100: the allowance of a request the person made: the most steps (tool calls) it may start and the most time it may work before it pauses. */
export interface RunLimit { steps: number; workMs: number; tickMs: number }

/** What a request ended up paused for, as the chat's line says it. */
export interface RunPause { cause: "time" | "steps"; steps: number; workedMs: number; limitMs: number; limitSteps: number }

/**
 * What a request has used of its allowance. The time is the time it worked: a tick adds the time since the last one, but never more than three ticks of it, so a computer that slept
 * for hours or a clock that was put back adds next to nothing, and nothing is added while the request waits for the person to answer a card.
 */
export class RunGuard {
  steps = 0;
  workedMs = 0;
  /** Set once the allowance is gone: the request stops where its turn ends. */
  pausing?: "time" | "steps";
  paused?: RunPause;
  /** The person stopped the request before it was paused: it is their stop, not a pause. */
  stopped?: true;
  readonly limit: RunLimit;
  private readonly clock: () => number;
  private last: number;

  constructor(limit: RunLimit, clock: () => number = Date.now) {
    this.limit = limit;
    this.clock = clock;
    this.last = clock();
  }

  step() { this.steps += 1; }

  /** The person has sent something else into the request (decision 0293): it has an allowance of its own, unless the request already paused or was stopped. */
  renew() {
    if (this.paused || this.stopped) return;
    this.steps = 0;
    this.workedMs = 0;
    this.pausing = undefined;
  }

  tick(waiting: boolean) {
    const now = this.clock();
    const gap = Math.min(Math.max(now - this.last, 0), this.limit.tickMs * 3);
    this.last = now;
    if (!waiting) this.workedMs += gap;
  }

  /** Which limit is reached, the time first. */
  reached(): "time" | "steps" | undefined {
    return this.workedMs >= this.limit.workMs ? "time" : this.steps >= this.limit.steps ? "steps" : undefined;
  }

  /** The request is being stopped now: what it had used. */
  stopping(cause: "time" | "steps"): RunPause {
    return this.paused ??= { cause, steps: this.steps, workedMs: Math.round(this.workedMs), limitMs: this.limit.workMs, limitSteps: this.limit.steps };
  }
}
