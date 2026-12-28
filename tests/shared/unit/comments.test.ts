import { describe, expect, it } from "vitest";
import {
  filterMentionMembers,
  findMentionQuery,
  parseCommentBody,
  resolveMentionIds,
} from "@shared/domain/comments";
import {
  COMMENT_MAX_LENGTH,
  createCommentSchema,
} from "@shared/contracts/board";

const maya = { userId: "maya-id", displayName: "Maya Chen" };
const ana = { userId: "ana-id", displayName: "Ana Torres" };
const anaShort = { userId: "ana-short-id", displayName: "Ana" };

describe("parseCommentBody", () => {
  it("keeps raw HTML and scripts as inert text", () => {
    const body = '<script>alert("x")</script> <b>bold</b>';
    expect(parseCommentBody(body, [])).toEqual([{ type: "text", text: body }]);
  });

  it("does not linkify dangerous schemes", () => {
    const body = "click javascript:alert(1) or data:text/html;base64,AAAA";
    const segments = parseCommentBody(body, []);
    expect(segments.every((segment) => segment.type === "text")).toBe(true);
  });

  it("linkifies http(s) URLs and trims sentence punctuation", () => {
    const segments = parseCommentBody(
      "See https://example.com/docs_(v2), then (https://example.com/a).",
      [],
    );
    expect(segments.filter((segment) => segment.type === "link")).toEqual([
      {
        type: "link",
        text: "https://example.com/docs_(v2)",
        href: "https://example.com/docs_(v2)",
      },
      {
        type: "link",
        text: "https://example.com/a",
        href: "https://example.com/a",
      },
    ]);
  });

  it("highlights only structured mentions at a word boundary", () => {
    const segments = parseCommentBody(
      "@Maya Chen please review; mail maya@example.com or ping @Ana Torres!",
      [maya, ana],
    );
    expect(segments.filter((segment) => segment.type === "mention")).toEqual([
      {
        type: "mention",
        text: "@Maya Chen",
        userId: "maya-id",
        displayName: "Maya Chen",
      },
      {
        type: "mention",
        text: "@Ana Torres",
        userId: "ana-id",
        displayName: "Ana Torres",
      },
    ]);
    // The email address is not a mention and not a link.
    expect(
      segments.some(
        (segment) =>
          segment.type === "text" && segment.text.includes("maya@example.com"),
      ),
    ).toBe(true);
  });

  it("prefers the longest matching display name", () => {
    const segments = parseCommentBody("@Ana Torres hi", [anaShort, ana]);
    expect(segments[0]).toMatchObject({ type: "mention", userId: "ana-id" });
  });

  it("preserves line breaks as text", () => {
    const segments = parseCommentBody("line one\nline two", []);
    expect(segments).toEqual([{ type: "text", text: "line one\nline two" }]);
  });
});

describe("resolveMentionIds", () => {
  const members = [
    { id: "maya-id", displayName: "Maya Chen" },
    { id: "ana-id", displayName: "Ana Torres" },
  ];

  it("finds unambiguous @Name occurrences case-insensitively", () => {
    expect(resolveMentionIds("@maya chen and @Ana Torres", members)).toEqual(
      expect.arrayContaining(["maya-id", "ana-id"]),
    );
    expect(resolveMentionIds("no mentions here", members)).toEqual([]);
    expect(resolveMentionIds("@Maya Cheney", members)).toEqual([]);
  });

  it("skips names shared by two members", () => {
    const duplicated = [
      { id: "one", displayName: "Sam Lee" },
      { id: "two", displayName: "Sam Lee" },
    ];
    expect(resolveMentionIds("@Sam Lee hi", duplicated)).toEqual([]);
  });
});

describe("mention autocomplete helpers", () => {
  it("finds the in-progress mention at the caret", () => {
    expect(findMentionQuery("hello @Ma", 9)).toEqual({ start: 6, query: "Ma" });
    expect(findMentionQuery("@Maya Ch", 8)).toEqual({
      start: 0,
      query: "Maya Ch",
    });
    expect(findMentionQuery("mail maya@example.com", 21)).toBeNull();
    expect(findMentionQuery("done @Maya Chen\nnext", 20)).toBeNull();
  });

  it("filters members accent-insensitively, best match first", () => {
    const members = [
      { displayName: "Diego Ramírez" },
      { displayName: "Maya Chen" },
      { displayName: "Ana Torres" },
    ];
    expect(filterMentionMembers(members, "ramirez")[0]?.displayName).toBe(
      "Diego Ramírez",
    );
    expect(filterMentionMembers(members, "a")[0]?.displayName).toBe(
      "Ana Torres",
    );
    expect(filterMentionMembers(members, "zzz")).toEqual([]);
  });
});

describe("comment schema bounds", () => {
  it("trims, rejects empty and caps length and mentions", () => {
    expect(createCommentSchema.parse({ body: "  hi  " }).body).toBe("hi");
    expect(createCommentSchema.safeParse({ body: "   " }).success).toBe(false);
    expect(
      createCommentSchema.safeParse({ body: "x".repeat(COMMENT_MAX_LENGTH) })
        .success,
    ).toBe(true);
    expect(
      createCommentSchema.safeParse({
        body: "x".repeat(COMMENT_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      createCommentSchema.safeParse({
        body: "hi",
        mentionedUserIds: Array.from({ length: 21 }, () => crypto.randomUUID()),
      }).success,
    ).toBe(false);
  });
});
