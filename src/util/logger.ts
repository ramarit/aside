import pc from "picocolors";

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

export interface LoggerOptions {
  debug?: boolean;
  quiet?: boolean;
}

/**
 * CLI logger. Status goes to stderr so `withaside diff --format json` can be
 * piped safely.
 */
export function createLogger(options: LoggerOptions = {}): Logger {
  const quiet = options.quiet ?? false;
  return {
    debug(message) {
      if (options.debug && !quiet) process.stderr.write(`${pc.dim(`[aside] ${message}`)}\n`);
    },
    info(message) {
      if (!quiet) process.stderr.write(`${pc.dim("aside")} ${message}\n`);
    },
    warn(message) {
      process.stderr.write(`${pc.yellow("aside warning")} ${message}\n`);
    },
    error(message) {
      process.stderr.write(`${pc.red("aside error")} ${message}\n`);
    },
  };
}
