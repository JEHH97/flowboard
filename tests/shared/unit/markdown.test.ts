import { describe, expect, it } from "vitest";
import { parseMarkdown } from "@shared/domain/markdown";

describe("safe markdown", () => {
  it("parses the supported subset and keeps raw HTML inert", () => {
    const blocks = parseMarkdown(
      "## Plan\n\n**Bold** and `code` [safe](https://example.com)\n\n- [x] Done\n- [ ] Next\n\n<script>alert(1)</script> [bad](javascript:alert(1))",
    );
    expect(blocks[0]).toMatchObject({ type: "heading", level: 2 });
    expect(blocks[1]).toMatchObject({ type: "paragraph" });
    expect(blocks[2]).toMatchObject({
      type: "checklist",
      items: [{ checked: true }, { checked: false }],
    });
    expect(JSON.stringify(blocks)).not.toContain('"href":"javascript:');
    expect(JSON.stringify(blocks)).toContain("<script>");
  });

  it("keeps structured mentions", () => {
    const blocks = parseMarkdown("Hi @Ana Torres", [
      {
        userId: "00000000-0000-4000-8000-000000000001",
        displayName: "Ana Torres",
      },
    ]);
    expect(JSON.stringify(blocks)).toContain('"type":"mention"');
  });
});
