import { test } from "node:test";
import assert from "node:assert/strict";
import { Limiter } from "../src/limiter.ts";

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setImmediate(r));

test("runs max at once, queues the rest FIFO and starts when one finishes", async () => {
  const l = new Limiter(2);
  const d = [deferred(), deferred(), deferred(), deferred()];
  const started: number[] = [];
  const queued: number[] = [];
  const ps = d.map((x, i) => l.run(async () => { started.push(i); await x.promise; return i; }, () => queued.push(i)));
  await tick();
  assert.deepEqual(started, [0, 1]);
  assert.deepEqual(queued, [2, 3]);
  assert.equal(l.active, 2);
  assert.equal(l.queued, 2);
  d[0].resolve();
  await tick();
  assert.deepEqual(started, [0, 1, 2]);
  d[1].resolve(); d[2].resolve(); d[3].resolve();
  assert.deepEqual(await Promise.all(ps), [0, 1, 2, 3]);
  assert.equal(l.active, 0);
  assert.equal(l.queued, 0);
});

test("a rejecting fn frees its slot", async () => {
  const l = new Limiter(1);
  const bad = l.run(async () => { throw new Error("boom"); });
  const good = l.run(async () => "ok");
  await assert.rejects(bad, /boom/);
  assert.equal(await good, "ok");
  assert.equal(l.active, 0);
});

test("release frees the slot early, once; the end of fn does not free it again", async () => {
  const l = new Limiter(1);
  const d = deferred();
  let release!: () => void;
  const first = l.run(async (r) => { release = r; await d.promise; });
  await tick();
  assert.equal(l.active, 1);
  release();
  release();
  assert.equal(l.active, 0);
  const second = deferred();
  const started: string[] = [];
  const p2 = l.run(async () => { started.push("second"); await second.promise; });
  const p3 = l.run(async () => { started.push("third"); });
  await tick();
  assert.deepEqual(started, ["second"]); // the slot went to one waiter only
  d.resolve();
  await first;
  await tick();
  assert.deepEqual(started, ["second"], "the first fn's end must not free a second slot");
  assert.equal(l.active, 1);
  second.resolve();
  await Promise.all([p2, p3]);
  assert.deepEqual(started, ["second", "third"]);
  assert.equal(l.active, 0);
});
