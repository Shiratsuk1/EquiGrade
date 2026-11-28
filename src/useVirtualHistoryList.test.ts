import { describe, expect, it } from "vitest";
import { computeVirtualWindow } from "./useVirtualHistoryList";

describe("computeVirtualWindow", () => {
  it("disables virtualization for empty lists or counts at/below threshold", () => {
    expect(
      computeVirtualWindow({
        totalCount: 0,
        scrollTop: 0,
        viewportHeight: 600,
        estimatedRowHeight: 68,
        overscan: 8,
        threshold: 80
      })
    ).toEqual({
      startIndex: 0,
      endIndex: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      virtualized: false
    });

    expect(
      computeVirtualWindow({
        totalCount: 50,
        scrollTop: 200,
        viewportHeight: 600,
        estimatedRowHeight: 68,
        overscan: 8,
        threshold: 80
      })
    ).toEqual({
      startIndex: 0,
      endIndex: 50,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      virtualized: false
    });
  });

  it("computes bounded visible slice and spacers for large lists across scroll positions", () => {
    const top = computeVirtualWindow({
      totalCount: 1000,
      scrollTop: 0,
      viewportHeight: 680,
      estimatedRowHeight: 68,
      overscan: 5,
      threshold: 80
    });
    expect(top.virtualized).toBe(true);
    expect(top.startIndex).toBe(0);
    expect(top.endIndex).toBe(15);
    expect(top.topSpacerPx).toBe(0);
    expect(top.bottomSpacerPx).toBe((1000 - 15) * 68);

    const middle = computeVirtualWindow({
      totalCount: 1000,
      scrollTop: 500 * 68,
      viewportHeight: 680,
      estimatedRowHeight: 68,
      overscan: 5,
      threshold: 80
    });
    expect(middle.startIndex).toBe(495);
    expect(middle.endIndex).toBe(515);
    expect(middle.topSpacerPx).toBe(495 * 68);
    expect(middle.bottomSpacerPx).toBe((1000 - 515) * 68);

    const bottom = computeVirtualWindow({
      totalCount: 1000,
      scrollTop: 995 * 68,
      viewportHeight: 680,
      estimatedRowHeight: 68,
      overscan: 5,
      threshold: 80
    });
    expect(bottom.endIndex).toBe(1000);
    expect(bottom.bottomSpacerPx).toBe(0);
  });

  it("falls back safely when viewportHeight is 0 (non-scrollable container or JSDOM)", () => {
    expect(
      computeVirtualWindow({
        totalCount: 200,
        scrollTop: 0,
        viewportHeight: 0,
        estimatedRowHeight: 68,
        overscan: 8,
        threshold: 80
      })
    ).toEqual({
      startIndex: 0,
      endIndex: 200,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      virtualized: false
    });
  });
});
