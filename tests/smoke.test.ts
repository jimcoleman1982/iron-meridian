import { describe, expect, it } from 'vitest';

describe('toolchain', () => {
  it('runs tests in the Node environment', () => {
    expect(typeof window).toBe('undefined');
    expect(1 + 1).toBe(2);
  });
});
