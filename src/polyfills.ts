import {Buffer} from 'buffer';
import process from 'process';

// Configure Node.js globals needed by GramJS (telegram) in browser environments.
const g = globalThis as unknown as {
  global?: typeof globalThis;
  Buffer?: typeof Buffer;
  process?: typeof process;
};

if (typeof g.global === 'undefined') {
  g.global = globalThis;
}

if (typeof g.Buffer === 'undefined') {
  g.Buffer = Buffer;
}

interface BrowserProcess {
  browser?: boolean;
  version?: string;
  versions?: Record<string, string>;
  env?: Record<string, string | undefined>;
  nextTick?: (cb: (...args: unknown[]) => void, ...args: unknown[]) => void;
}

const proc = ((g.process as unknown) || (process as unknown)) as BrowserProcess;
proc.browser = true;
if (!proc.version) {
  proc.version = 'v18.0.0';
}
if (!proc.versions) {
  proc.versions = {node: '18.0.0'};
}
if (!proc.env) {
  proc.env = {};
}
if (typeof proc.nextTick !== 'function') {
  proc.nextTick = (cb: (...args: unknown[]) => void, ...args: unknown[]) => {
    Promise.resolve().then(() => cb(...args));
  };
}
g.process = proc as unknown as typeof process;

export {};
