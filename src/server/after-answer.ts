import 'server-only';
import { after } from 'next/server';
import { describeError } from './log';

/**
 * Runs a task once the answer has been sent. The answer doesn't wait for it, so neither its time nor
 * its failure shows in the answer. Vercel keeps the function awake until the task is done.
 */
export function runAfterAnswer(task: () => Promise<void>): void {
  after(async () => {
    try {
      await task();
    } catch (error) {
      console.error(`[after] ${describeError(error)}`);
    }
  });
}
