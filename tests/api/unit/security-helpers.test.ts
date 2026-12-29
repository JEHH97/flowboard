import { describe, expect, it } from "vitest";
import { escapeCsvCell } from "@api/modules/portability/routes";
import { attachmentBodyMatchesType } from "@api/modules/rich-cards/routes";
import { maskSensitiveUrl } from "@api/platform/logging";

describe("CSV export escaping", () => {
  it("neutralises spreadsheet formula cells", () => {
    for (const value of [
      "=2+2",
      "+2+2",
      "-2+2",
      "@SUM(A1)",
      "\t=2+2",
      "\r=2+2",
    ])
      expect(escapeCsvCell(value)).toBe(`"'${value}"`);
    expect(escapeCsvCell(" =2+2")).toBe(`"' =2+2"`);
  });

  it("keeps ordinary cells quoted and escapes quotes", () => {
    expect(escapeCsvCell("Hello")).toBe('"Hello"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell(null)).toBe('""');
    expect(escapeCsvCell(42)).toBe('"42"');
  });
});

describe("request log URL masking", () => {
  it("masks invite tokens and socket tickets", () => {
    expect(maskSensitiveUrl("/invite/secret-token")).toBe("/invite/[redacted]");
    expect(maskSensitiveUrl("/invites/secret-token/accept")).toBe(
      "/invites/[redacted]/accept",
    );
    expect(maskSensitiveUrl("/boards/abc/live?ticket=secret&x=1")).toBe(
      "/boards/abc/live?ticket=[redacted]&x=1",
    );
    expect(maskSensitiveUrl("/boards/abc/cards")).toBe("/boards/abc/cards");
  });
});

describe("attachment magic-byte sniffing", () => {
  it("accepts bodies that match the declared type", () => {
    expect(
      attachmentBodyMatchesType(
        "image/png",
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
      ),
    ).toBe(true);
    expect(
      attachmentBodyMatchesType("application/pdf", Buffer.from("%PDF-1.7")),
    ).toBe(true);
    expect(attachmentBodyMatchesType("text/plain", Buffer.from("hello"))).toBe(
      true,
    );
    expect(
      attachmentBodyMatchesType(
        "application/zip",
        Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]),
      ),
    ).toBe(true);
  });

  it("rejects HTML disguised as an image, PDF or text file", () => {
    const html = Buffer.from("<!DOCTYPE html><script>alert(1)</script>");
    expect(attachmentBodyMatchesType("image/png", html)).toBe(false);
    expect(attachmentBodyMatchesType("application/pdf", html)).toBe(false);
    expect(attachmentBodyMatchesType("text/plain", html)).toBe(false);
    expect(
      attachmentBodyMatchesType(
        "text/csv",
        Buffer.from("  <html><body>x</body></html>"),
      ),
    ).toBe(false);
    expect(
      attachmentBodyMatchesType("text/plain", Buffer.from([104, 0, 105])),
    ).toBe(false);
  });
});
