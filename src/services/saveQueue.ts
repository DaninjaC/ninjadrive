export const INDEX_SAVE_DEBOUNCE_MS = 2500;

/**
 * Detects Telegram MTProto FLOOD_WAIT errors across GramJS FloodWaitError instances and raw RPC strings.
 */
export function isTelegramFloodWaitError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'object') {
    const rec = error as {
      name?: string;
      errorMessage?: string;
      seconds?: unknown;
      message?: string;
    };
    if (rec.name === 'FloodWaitError') return true;
    if (
      typeof rec.errorMessage === 'string' &&
      /FLOOD_WAIT/i.test(rec.errorMessage)
    ) {
      return true;
    }
    if (typeof rec.seconds === 'number' && rec.seconds > 0) {
      return true;
    }
    if (
      typeof rec.message === 'string' &&
      (/FLOOD_WAIT/i.test(rec.message) ||
        /A wait of \d+ seconds is required/i.test(rec.message))
    ) {
      return true;
    }
  }
  return /FLOOD_WAIT/i.test(String(error));
}

/**
 * Strict sequential Promise mutex/queue ensuring index mutations and Telegram index.json saves
 * never execute concurrently or interleave.
 */
export function createSerializedTaskQueue() {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    pending += 1;
    const run = tail.then(
      async () => {
        try {
          return await task();
        } finally {
          pending = Math.max(0, pending - 1);
        }
      },
      async () => {
        try {
          return await task();
        } finally {
          pending = Math.max(0, pending - 1);
        }
      }
    );
    // Keep the queue alive even if one task rejects
    tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  const getPendingCount = () => pending;

  return {enqueue, getPendingCount};
}

/**
 * Debounces and coalesces rapid mutations occurring within `delayMs` into a single flush call.
 * All callers sharing a coalesced window resolve/reject together from that single flush.
 * If new mutations arrive while a flush is already running, a fresh debounced flush is scheduled.
 */
export function createDebouncedCoalescer<T>(
  delayMs: number,
  flushFn: () => Promise<T>
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let pendingWaiters: Array<{
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
  }> = [];

  const runFlush = () => {
    timer = null;
    const batchWaiters = pendingWaiters;
    pendingWaiters = [];
    if (batchWaiters.length === 0) return;

    inFlight = true;
    void Promise.resolve()
      .then(() => flushFn())
      .then(
        (result) => {
          inFlight = false;
          for (const w of batchWaiters) {
            w.resolve(result);
          }
        },
        (err) => {
          inFlight = false;
          for (const w of batchWaiters) {
            w.reject(err);
          }
        }
      );
  };

  const schedule = (): Promise<T> => {
    if (timer !== null) {
      clearTimeout(timer);
    }
    const promise = new Promise<T>((resolve, reject) => {
      pendingWaiters.push({resolve, reject});
    });
    timer = setTimeout(runFlush, delayMs);
    return promise;
  };

  const flushNow = (): Promise<T | undefined> => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pendingWaiters.length === 0) {
      return Promise.resolve(undefined);
    }
    const promise = new Promise<T>((resolve, reject) => {
      pendingWaiters.push({resolve, reject});
    });
    runFlush();
    return promise;
  };

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingWaiters = [];
  };

  const hasScheduledTimer = () => timer !== null;
  const hasPending = () =>
    timer !== null || inFlight || pendingWaiters.length > 0;

  return {
    schedule,
    flushNow,
    cancel,
    hasScheduledTimer,
    hasPending,
  };
}

/**
 * Executes an async operation with automatic retries and fixed backoff (default: 2 retries, 2000ms backoff).
 */
export async function runWithRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    maxRetries?: number;
    delayMs?: number;
    sleep?: (ms: number) => Promise<void>;
  } = {}
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? 2);
  const delayMs = Math.max(0, options.delayMs ?? 2000);
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (attempt < maxRetries) {
        await sleep(delayMs);
      }
    }
  }
  throw lastError;
}
