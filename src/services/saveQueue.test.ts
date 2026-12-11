import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INDEX_SAVE_DEBOUNCE_MS,
  createDebouncedCoalescer,
  createSerializedTaskQueue,
  isTelegramFloodWaitError,
  runWithRetry,
} from './saveQueue';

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

test('isTelegramFloodWaitError detects GramJS FloodWaitError, RPC codes, and wait messages', () => {
  assert.equal(INDEX_SAVE_DEBOUNCE_MS, 2500);

  const gramJsError = Object.assign(new Error('A wait of 42 seconds is required'), {
    name: 'FloodWaitError',
    seconds: 42,
    errorMessage: 'FLOOD_WAIT_42',
  });
  assert.equal(isTelegramFloodWaitError(gramJsError), true);
  assert.equal(
    isTelegramFloodWaitError({errorMessage: 'FLOOD_WAIT_15'}),
    true
  );
  assert.equal(
    isTelegramFloodWaitError(new Error('RPCError: FLOOD_WAIT_30 on messages.UpdatePinnedMessage')),
    true
  );
  assert.equal(
    isTelegramFloodWaitError(new Error('A wait of 18 seconds is required')),
    true
  );
  assert.equal(
    isTelegramFloodWaitError(new Error('CHANNEL_PRIVATE')),
    false
  );
  assert.equal(isTelegramFloodWaitError(null), false);
});

test('createDebouncedCoalescer collapses rapid mutations into 1 flush and schedules a fresh flush for mid-flight edits', async () => {
  let flushCount = 0;
  let value = 0;
  const coalescer = createDebouncedCoalescer<number>(30, async () => {
    flushCount += 1;
    const snap = value;
    await new Promise((r) => setTimeout(r, 25));
    return snap;
  });

  assert.equal(coalescer.hasPending(), false);

  // Rapid burst of 3 edits within the debounce window -> single flush
  value = 1;
  const p1 = coalescer.schedule();
  await new Promise((r) => setTimeout(r, 10));
  value = 2;
  const p2 = coalescer.schedule();
  await new Promise((r) => setTimeout(r, 10));
  value = 3;
  const p3 = coalescer.schedule();

  assert.equal(coalescer.hasScheduledTimer(), true);
  assert.equal(coalescer.hasPending(), true);

  const results = await Promise.all([p1, p2, p3]);
  assert.deepEqual(results, [3, 3, 3]);
  assert.equal(flushCount, 1);
  assert.equal(coalescer.hasPending(), false);

  // Trigger a flush and schedule another edit while it is in-flight
  value = 10;
  const p4 = coalescer.schedule();
  await new Promise((r) => setTimeout(r, 38)); // flush #2 is now in-flight
  value = 20;
  const p5 = coalescer.schedule();
  assert.equal(coalescer.hasScheduledTimer(), true);

  assert.equal(await p4, 10);
  assert.equal(await p5, 20);
  assert.equal(flushCount, 3);
  assert.equal(coalescer.hasPending(), false);

  // Cancel clears scheduled timer without executing flush
  const beforeCancel = flushCount;
  void coalescer.schedule();
  assert.equal(coalescer.hasScheduledTimer(), true);
  coalescer.cancel();
  assert.equal(coalescer.hasScheduledTimer(), false);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(flushCount, beforeCancel);
});
