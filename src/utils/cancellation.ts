import { AsyncLocalStorage } from 'node:async_hooks';
import { RequestCancelledError } from '../errors/index.js';

/** The tool call running in the current async context. */
interface Call {
  signal: AbortSignal;
  /** A read-only tool's POSTs only look things up, so it can stop at any time. */
  readOnly: boolean;
  /** Set once the call sends a write; from then on it runs to the end. */
  wrote: boolean;
}

const storage = new AsyncLocalStorage<Call | undefined>();

/**
 * Run a tool call whose outbound requests stop when `signal` aborts, which it
 * does when the client disconnects or cancels. A tool that isn't `readOnly`
 * stops only before its first write: stopping between two would leave a change
 * half made.
 */
export function runCancellable<T>(signal: AbortSignal | undefined, readOnly: boolean, fn: () => T): T {
  return storage.run(signal && { signal, readOnly, wrote: false }, fn);
}

/** Run work that other calls may be waiting for too, so one client leaving can't stop it. */
export function runDetached<T>(fn: () => T): T {
  return storage.run(undefined, fn);
}

/** The signal that stops the current call's reads, or undefined if nothing should. */
export function cancelSignal(): AbortSignal | undefined {
  const call = storage.getStore();
  return call && !call.wrote ? call.signal : undefined;
}

/** Throw if the current call has been cancelled and can still stop. */
export function throwIfCancelled(): void {
  if (cancelSignal()?.aborted) throw new RequestCancelledError();
}

/** Say that the current call is about to send a write, unless it's been cancelled: then nothing is sent. */
export function beginWrite(): void {
  throwIfCancelled();
  const call = storage.getStore();
  if (call && !call.readOnly) call.wrote = true;
}
