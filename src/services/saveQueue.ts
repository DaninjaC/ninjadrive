/**
 * Strict sequential Promise mutex/queue ensuring index mutations and Telegram index.json saves
 * never execute concurrently or interleave.
 */
export function createSerializedTaskQueue() {
  let tail: Promise<void> = Promise.resolve();

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    // Keep the queue alive even if one task rejects
    tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  return {enqueue};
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
