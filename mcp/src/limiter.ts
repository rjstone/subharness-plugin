// FIFO concurrency limiter: at most `max` functions run at once; the rest wait their turn.
export class Limiter {
  #max: number;
  #active = 0;
  #waiting: Array<() => void> = [];

  constructor(max: number) {
    this.#max = max;
  }

  get active(): number {
    return this.#active;
  }

  get queued(): number {
    return this.#waiting.length;
  }

  /**
   * Runs `fn` once a slot is free. `fn` gets `release`, which frees the slot early (for a run given up on that has
   * not settled yet); the slot is freed once, by whichever of `release` and the end of `fn` comes first.
   */
  async run<T>(fn: (release: () => void) => Promise<T>, onQueued?: () => void): Promise<T> {
    if (this.#active >= this.#max) {
      await new Promise<void>((resolve) => {
        this.#waiting.push(resolve);
        onQueued?.();
      });
      // the finishing task handed its slot over (active was not decremented)
    } else {
      this.#active++;
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const next = this.#waiting.shift();
      if (next) next();
      else this.#active--;
    };
    try {
      return await fn(release);
    } finally {
      release();
    }
  }
}
