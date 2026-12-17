export class PollTimeoutError extends Error {
  constructor(description: string, timeoutMs: number) {
    super(`Timed out after ${timeoutMs} ms waiting for ${description}`);
    this.name = "PollTimeoutError";
  }
}

export class PollAbortedError extends Error {
  constructor(description: string) {
    super(`Stopped waiting for ${description}`);
    this.name = "PollAbortedError";
  }
}

function waitForMilliseconds(durationMs: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, durationMs);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

export async function pollUntil<Value>(options: {
  description: string;
  read: () => Promise<Value>;
  isDone: (value: Value) => boolean;
  intervalMs: number;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<Value> {
  const { description, read, isDone, intervalMs, timeoutMs, signal } = options;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) throw new PollAbortedError(description);
    const value = await read();
    if (isDone(value)) return value;
    if (Date.now() + intervalMs > deadline) throw new PollTimeoutError(description, timeoutMs);
    await waitForMilliseconds(intervalMs, signal);
  }
}
