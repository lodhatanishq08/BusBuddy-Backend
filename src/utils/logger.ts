type LogLevel = 'info' | 'warn' | 'error';

type LogDetails = Record<string, unknown>;

function write(level: LogLevel, message: string, details: LogDetails = {}): void {
  const entry = {
    level,
    message,
    timestamp: new Date().toISOString(),
    ...details,
  };

  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
    return;
  }

  if (level === 'warn') {
    console.warn(line);
    return;
  }

  console.log(line);
}

export const logger = {
  info: (message: string, details?: LogDetails) => write('info', message, details),
  warn: (message: string, details?: LogDetails) => write('warn', message, details),
  error: (message: string, details?: LogDetails) => write('error', message, details),
};
