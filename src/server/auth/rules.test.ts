// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { findSignUpProblem } from './rules';

describe('findSignUpProblem', () => {
  it.each(['\u212Aelvin', 'bac\u212A', 'ma\u017Fter'])('refuses %j, which is a normal name only in lower case', (username) => {
    const problem = findSignUpProblem({ username, email: 'ada@example.com', password: 'a long enough password' });
    expect(problem?.code).toBe('INVALID_USERNAME');
  });
});
