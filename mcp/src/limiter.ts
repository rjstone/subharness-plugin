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

  async run<T>(fn: () => Promise<T>, onQueued?: () => void): Promise<T> {
    if (this.#active >= this.#max) {
      await new Promise<void>((resolve) => {
        this.#waiting.push(resolve);
        onQueued?.();
      });
      // the finishing task handed its slot over (active was not decremented)
    } else {
      this.#active++;
    }
    try {
      return await fn();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#active--;
    }
  }
}
