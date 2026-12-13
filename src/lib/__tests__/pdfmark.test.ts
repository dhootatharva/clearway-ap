import { describe, expect, it } from "vitest";
import { findBoxes } from "../../components/PdfPane";

const item = (str: string, left: number) => ({ str, box: { left, top: 10, width: 100, height: 12 } });

describe("marking a value on the PDF", () => {
  it("finds a phrase the PDF stores as several pieces", () => {
    const boxes = findBoxes([item("Invoice No.", 0), item("TOTAL", 200), item("DUE", 320), item("$4,845.00", 440)], "Total Due: $4,845.00");
    expect(boxes.map((b) => b.left)).toEqual([200, 320, 440]);
  });

  it("marks only the matching part of a longer piece of text", () => {
    const [box] = findBoxes([item("PO: PO-7702", 0)], "PO-7702");
    expect(box.left).toBeCloseTo(100 * (2 / 8));
    expect(box.width).toBeCloseTo(100 * (6 / 8));
  });

  it("marks nothing when the text is not on the page, as with a scan", () => {
    expect(findBoxes([], "INV-1")).toEqual([]);
    expect(findBoxes([item("Ridgeline Carriers", 0)], "INV-1")).toEqual([]);
  });
});
