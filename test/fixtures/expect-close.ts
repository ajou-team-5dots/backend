/**
 * Deep equality with numbers allowed to differ by one 1e-4 step: reference comparisons
 * (SCREEN_API_GUIDE.md 7장, rounding and summing order). Object keys must match exactly.
 */
export const expectClose = (actual: unknown, expected: unknown, at = ''): void => {
  if (typeof expected === 'number' && typeof actual === 'number') {
    expect(Math.abs(actual - expected), at).toBeLessThanOrEqual(1e-4 + 1e-9);
    return;
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    expect(actual.length, at).toBe(expected.length);
    expected.forEach((e, i) => {
      expectClose(actual[i], e, `${at}[${i}]`);
    });
    return;
  }
  if (
    expected !== null &&
    typeof expected === 'object' &&
    actual !== null &&
    typeof actual === 'object'
  ) {
    expect(Object.keys(actual).sort(), at).toEqual(Object.keys(expected).sort());
    Object.entries(expected).forEach(([key, e]) => {
      expectClose((actual as Record<string, unknown>)[key], e, `${at}.${key}`);
    });
    return;
  }
  expect(actual, at).toEqual(expected);
};
