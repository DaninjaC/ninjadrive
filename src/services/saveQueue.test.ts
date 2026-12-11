import test from 'node:test';
import assert from 'node:assert/strict';
import {createSerializedTaskQueue, runWithRetry} from './saveQueue';

test('createSerializedTaskQueue runs concurrent mutations strictly sequentially and survives errors', async () => {
  const queue = createSerializedTaskQueue();
  const events: string[] = [];
  let state = 0;

  assert.equal(queue.getPendingCount(), 0);

  const p1 = queue.enqueue(async () => {
    events.push('start-1');
    const snap = state;
    await new Promise((r) => setTimeout(r, 25));
    state = snap + 1;
    events.push('end-1');
    return state;
  });

  const p2 = queue.enqueue(async () => {
    events.push('start-2-fail');
    throw new Error('transient');
  });

  const p3 = queue.enqueue(async () => {
    events.push('start-3');
    const snap = state;
    await new Promise((r) => setTimeout(r, 5));
    state = snap + 10;
    events.push('end-3');
    return state;
  });

  assert.equal(queue.getPendingCount(), 3);
  assert.equal(await p1, 1);
  await assert.rejects(p2, /transient/);
  assert.equal(await p3, 11);
  assert.equal(queue.getPendingCount(), 0);
  assert.deepEqual(events, ['start-1', 'end-1', 'start-2-fail', 'start-3', 'end-3']);
});

test('runWithRetry retries twice with configured backoff and succeeds on third attempt', async () => {
  const sleeps: number[] = [];
  let attempts = 0;

  const result = await runWithRetry(
    async () => {
      attempts++;
      if (attempts < 3) {
        throw new Error(`fail-${attempts}`);
      }
      return 'saved';
    },
    {
      maxRetries: 2,
      delayMs: 2000,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    }
  );

  assert.equal(result, 'saved');
  assert.equal(attempts, 3);
  assert.deepEqual(sleeps, [2000, 2000]);
});

test('runWithRetry throws final error after exhausting retries', async () => {
  let attempts = 0;
  await assert.rejects(
    runWithRetry(
      async () => {
        attempts++;
        throw new Error(`network-${attempts}`);
      },
      {
        maxRetries: 2,
        delayMs: 10,
        sleep: async () => undefined,
      }
    ),
    /network-3/
  );
  assert.equal(attempts, 3);
});
