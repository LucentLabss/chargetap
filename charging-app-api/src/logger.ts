export type Logger = {
  info(message: string, details?: object): void;
  warn(message: string, details?: object): void;
  error(message: string, details?: object): void;
};

function writeLogLine(level: string, message: string, details: object | undefined) {
  const line = JSON.stringify({ level, time: new Date().toISOString(), message, ...details });
  (level === "error" ? process.stderr : process.stdout).write(`${line}\n`);
}

export function describeFailureForLog(failure: unknown): { error: string; stack?: string } {
  return failure instanceof Error
    ? { error: failure.message, stack: failure.stack }
    : { error: String(failure) };
}

export const consoleLogger: Logger = {
  info: (message, details) => writeLogLine("info", message, details),
  warn: (message, details) => writeLogLine("warn", message, details),
  error: (message, details) => writeLogLine("error", message, details),
};
