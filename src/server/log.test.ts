// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { describeError } from './log';

describe('describeError', () => {
  it('shows the code when the message is empty, as when every address of a host fails', () => {
    const failed = Object.assign(new AggregateError([new Error('one'), new Error('two')]), { code: 'ECONNREFUSED' });
    expect(describeError(failed)).toBe('AggregateError: ECONNREFUSED');
    expect(describeError(new Error('No connection.', { cause: failed }))).toBe(
      'Error: No connection., caused by AggregateError: ECONNREFUSED',
    );
  });

  it('describes an error without message and code, and a value that is no error', () => {
    expect(describeError(new Error())).toBe('Error: no message');
    expect(describeError('text')).toBe('Unknown error');
  });
});
