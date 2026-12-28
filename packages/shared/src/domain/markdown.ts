import { parseCommentBody, type CommentMentionRef } from "./comments.js";

/**
 * Safe Markdown subset. Parsing returns plain data only; renderers turn it
 * into framework nodes and never inject raw HTML. Links are restricted to
 * http(s), code is inert, and unsupported syntax remains visible text.
 */
export type MarkdownInline =
  | { type: "text"; text: string }
  | { type: "strong"; children: MarkdownInline[] }
  | { type: "emphasis"; children: MarkdownInline[] }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string }
  | { type: "mention"; text: string; userId: string; displayName: string };

export type MarkdownBlock =
  | { type: "paragraph"; children: MarkdownInline[] }
  | { type: "heading"; level: 2 | 3; children: MarkdownInline[] }
  | { type: "list"; ordered: boolean; items: MarkdownInline[][] }
  | {
      type: "checklist";
      items: Array<{ checked: boolean; children: MarkdownInline[] }>;
    }
  | { type: "code"; text: string }
  | { type: "quote"; children: MarkdownInline[] };

function safeHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

export function parseMarkdownInline(
  input: string,
  mentions: CommentMentionRef[] = [],
): MarkdownInline[] {
  const out: MarkdownInline[] = [];
  let rest = input;
  const pushText = (text: string) => {
    if (!text) return;
    for (const segment of parseCommentBody(text, mentions)) {
      if (segment.type === "mention")
        out.push({
          type: "mention",
          text: segment.text,
          userId: segment.userId,
          displayName: segment.displayName,
        });
      else if (segment.type === "link")
        out.push({ type: "link", text: segment.text, href: segment.href });
      else out.push({ type: "text", text: segment.text });
    }
  };

  while (rest.length) {
    const patterns: Array<{
      regex: RegExp;
      make: (match: RegExpExecArray) => MarkdownInline | null;
    }> = [
      {
        regex: /`([^`\n]+)`/,
        make: (m) => ({ type: "code", text: m[1] ?? "" }),
      },
      {
        regex: /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/i,
        make: (m) => {
          const href = safeHref(m[2] ?? "");
          return href ? { type: "link", text: m[1] ?? href, href } : null;
        },
      },
      {
        regex: /\*\*([^*\n]+)\*\*/,
        make: (m) => ({
          type: "strong",
          children: parseMarkdownInline(m[1] ?? "", mentions),
        }),
      },
      {
        regex: /(^|[^*])\*([^*\n]+)\*/,
        make: (m) => ({
          type: "emphasis",
          children: parseMarkdownInline(m[2] ?? "", mentions),
        }),
      },
      {
        regex: /_([^_\n]+)_/,
        make: (m) => ({
          type: "emphasis",
          children: parseMarkdownInline(m[1] ?? "", mentions),
        }),
      },
    ];
    let best:
      | {
          index: number;
          length: number;
          node: MarkdownInline;
          prefix?: string;
        }
      | undefined;
    for (const pattern of patterns) {
      const match = pattern.regex.exec(rest);
      if (!match) continue;
      const node = pattern.make(match);
      if (!node) continue;
      const prefix =
        pattern.regex.source.startsWith("(^|") && match[1] ? match[1] : "";
      const index = match.index + prefix.length;
      if (!best || index < best.index)
        best = { index, length: match[0].length - prefix.length, node, prefix };
    }
    if (!best) {
      pushText(rest);
      break;
    }
    pushText(rest.slice(0, best.index));
    out.push(best.node);
    rest = rest.slice(best.index + best.length);
  }
  return out;
}

export function parseMarkdown(
  input: string,
  mentions: CommentMentionRef[] = [],
): MarkdownBlock[] {
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (!paragraph.length) return;
    blocks.push({
      type: "paragraph",
      children: parseMarkdownInline(paragraph.join("\n"), mentions),
    });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^```/.test(line.trim())) {
      flush();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test((lines[i] ?? "").trim())) {
        code.push(lines[i] ?? "");
        i += 1;
      }
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = /^(#{2,3})\s+(.+)$/.exec(line.trim());
    if (heading) {
      flush();
      blocks.push({
        type: "heading",
        level: heading[1]?.length === 2 ? 2 : 3,
        children: parseMarkdownInline(heading[2] ?? "", mentions),
      });
      continue;
    }
    if (/^>\s?/.test(line.trim())) {
      flush();
      const quote = [line.trim().replace(/^>\s?/, "")];
      while (
        i + 1 < lines.length &&
        /^>\s?/.test((lines[i + 1] ?? "").trim())
      ) {
        i += 1;
        quote.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
      }
      blocks.push({
        type: "quote",
        children: parseMarkdownInline(quote.join("\n"), mentions),
      });
      continue;
    }
    const checklist = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (checklist) {
      flush();
      const items = [
        {
          checked: (checklist[1] ?? "").toLowerCase() === "x",
          children: parseMarkdownInline(checklist[2] ?? "", mentions),
        },
      ];
      while (i + 1 < lines.length) {
        const next = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(lines[i + 1] ?? "");
        if (!next) break;
        i += 1;
        items.push({
          checked: (next[1] ?? "").toLowerCase() === "x",
          children: parseMarkdownInline(next[2] ?? "", mentions),
        });
      }
      blocks.push({ type: "checklist", items });
      continue;
    }
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (bullet || ordered) {
      flush();
      const isOrdered = Boolean(ordered);
      const items = [
        parseMarkdownInline((bullet ?? ordered)?.[1] ?? "", mentions),
      ];
      while (i + 1 < lines.length) {
        const next = isOrdered
          ? /^\s*\d+[.)]\s+(.+)$/.exec(lines[i + 1] ?? "")
          : /^\s*[-*]\s+(?!\[[ xX]\]\s)(.+)$/.exec(lines[i + 1] ?? "");
        if (!next) break;
        i += 1;
        items.push(parseMarkdownInline(next[1] ?? "", mentions));
      }
      blocks.push({ type: "list", ordered: isOrdered, items });
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}
