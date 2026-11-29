import {
  generationViewportHeight,
  generationWindowStart,
  visibleGenerationCount,
} from './generationView';

describe('visibleGenerationCount', () => {
  it('uses explicit generation selections', () => {
    expect(visibleGenerationCount('4', 1)).toBe(4);
    expect(visibleGenerationCount('6', 0.5)).toBe(6);
    expect(visibleGenerationCount('8', 2)).toBe(8);
  });

  it('keeps All uncapped', () => {
    expect(visibleGenerationCount('0', 1)).toBe(0);
  });

  it('adjusts Auto by zoom', () => {
    expect(visibleGenerationCount('auto', 1)).toBe(4);
    expect(visibleGenerationCount('auto', 0.8)).toBe(5);
    expect(visibleGenerationCount('auto', 0.6)).toBe(6);
    expect(visibleGenerationCount('auto', 0.4)).toBe(8);
    expect(visibleGenerationCount('auto', 0.39)).toBe(0);
  });
});

describe('generationViewportHeight', () => {
  it('shows exactly the requested number of rows', () => {
    expect(generationViewportHeight(4)).toBe(872);
    expect(generationViewportHeight(6)).toBe(1308);
    expect(generationViewportHeight(8)).toBe(1744);
  });

  it('uses measured card row heights', () => {
    expect(generationViewportHeight(8, 169.25)).toBe(2090);
  });

  it('leaves All uncapped', () => {
    expect(generationViewportHeight(0)).toBeUndefined();
    expect(generationViewportHeight(undefined)).toBeUndefined();
  });
});

describe('generationWindowStart', () => {
  it('places the target row inside a full window', () => {
    expect(generationWindowStart(4, 10, 4)).toBe(3);
    expect(generationWindowStart(0, 10, 4)).toBe(0);
    expect(generationWindowStart(9, 10, 4)).toBe(6);
  });

  it('shows all rows when the tree is shorter than the window', () => {
    expect(generationWindowStart(1, 3, 4)).toBe(0);
  });

  it('does not snap when All is selected', () => {
    expect(generationWindowStart(4, 10, 0)).toBe(0);
  });
});
