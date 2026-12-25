/**
 * Plain-text comment rendering helpers (Phase 3b).
 *
 * Comments are never markdown and never raw HTML: the body is stored
 * verbatim and split here into text / mention / link segments, which
 * the web app renders as React nodes. A mention segment only appears
 * for a structured mention (a board member id stored with the
 * comment) whose "@Display Name" actually occurs in the body, and a
 * link segment only for http(s) URLs, so `javascript:` and friends
 * stay inert text.
 */

export interface CommentMentionRef {
  userId: string;
  displayName: string;
}

export type CommentSegment =
  | { type: "text"; text: string }
  | { type: "mention"; text: string; userId: string; displayName: string }
  | { type: "link"; text: string; href: string };

const BOUNDARY_BEFORE = /[\s([{¿¡"'«]/u;
const WORD_AFTER = /[\p{L}\p{N}_]/u;
const LINK_AT = /^https?:\/\/[^\s<>"']+/iu;

function isBoundaryBefore(body: string, index: number): boolean {
  return index === 0 || BOUNDARY_BEFORE.test(body[index - 1] as string);
}

function mentionAt(
  body: string,
  index: number,
  mentions: CommentMentionRef[],
): { mention: CommentMentionRef; length: number } | null {
  if (body[index] !== "@" || !isBoundaryBefore(body, index)) return null;
  const rest = body.slice(index + 1).toLowerCase();
  // Longest name first so "@Ana Torres" wins over a member named "Ana".
  const candidates = [...mentions].sort(
    (a, b) => b.displayName.length - a.displayName.length,
  );
  for (const mention of candidates) {
    const name = mention.displayName.toLowerCase();
    if (!rest.startsWith(name)) continue;
    const after = body[index + 1 + mention.displayName.length];
    if (after !== undefined && WORD_AFTER.test(after)) continue;
    return { mention, length: 1 + mention.displayName.length };
  }
  return null;
}

function linkAt(
  body: string,
  index: number,
): { text: string; href: string } | null {
  if (!isBoundaryBefore(body, index)) return null;
  const match = LINK_AT.exec(body.slice(index));
  if (!match) return null;
  let text = match[0];
  // Sentence punctuation and unmatched closers are not part of the URL.
  for (;;) {
    const last = text.at(-1) as string;
    if (".,;:!?".includes(last)) {
      text = text.slice(0, -1);
      continue;
    }
    const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
    const opener = pairs[last];
    if (opener && text.split(last).length > text.split(opener).length) {
      text = text.slice(0, -1);
      continue;
    }
    break;
  }
  // "https://" alone (or with only punctuation) is not a link.
  if (!/^https?:\/\/[^\s/]+/iu.test(text)) return null;
  return { text, href: text };
}

export function parseCommentBody(
  body: string,
  mentions: CommentMentionRef[],
): CommentSegment[] {
  const segments: CommentSegment[] = [];
  let text = "";
  const flush = () => {
    if (text) segments.push({ type: "text", text });
    text = "";
  };
  let index = 0;
  while (index < body.length) {
    const mention = mentionAt(body, index, mentions);
    if (mention) {
      flush();
      segments.push({
        type: "mention",
        text: body.slice(index, index + mention.length),
        userId: mention.mention.userId,
        displayName: mention.mention.displayName,
      });
      index += mention.length;
      continue;
    }
    const link = linkAt(body, index);
    if (link) {
      flush();
      segments.push({ type: "link", text: link.text, href: link.href });
      index += link.text.length;
      continue;
    }
    text += body[index];
    index += 1;
  }
  flush();
  return segments;
}

/**
 * Member ids whose "@Display Name" occurs in the body. Names shared by
 * two members are ambiguous in plain text, so they are skipped here;
 * the composer sends the explicitly picked id for those.
 */
export function resolveMentionIds(
  body: string,
  members: Array<{ id: string; displayName: string }>,
): string[] {
  const nameCounts = new Map<string, number>();
  for (const member of members) {
    const key = member.displayName.toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const unique = members.filter(
    (member) => nameCounts.get(member.displayName.toLowerCase()) === 1,
  );
  const refs = unique.map((member) => ({
    userId: member.id,
    displayName: member.displayName,
  }));
  const found = new Set<string>();
  for (let index = 0; index < body.length; index += 1) {
    const hit = mentionAt(body, index, refs);
    if (hit) found.add(hit.mention.userId);
  }
  return [...found];
}

export interface MentionQuery {
  /** Index of the "@" in the text. */
  start: number;
  query: string;
}

/**
 * The in-progress "@…" mention ending at the caret, or null. The query
 * may contain one space so "@Maya Ch" still completes "Maya Chen".
 */
export function findMentionQuery(
  text: string,
  caret: number,
): MentionQuery | null {
  const before = text.slice(0, caret);
  const match =
    /(?:^|[\s([{¿¡"'«])@([\p{L}\p{N}._-]*(?: [\p{L}\p{N}._-]*)?)$/u.exec(
      before,
    );
  if (!match) return null;
  const query = match[1] as string;
  if (query.length > 40) return null;
  return { start: caret - query.length - 1, query };
}

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** Accent-insensitive member filter for the mention autocomplete. */
export function filterMentionMembers<T extends { displayName: string }>(
  members: T[],
  query: string,
  limit = 6,
): T[] {
  const needle = fold(query.trim());
  const scored = members
    .map((member) => {
      const name = fold(member.displayName);
      const score = !needle
        ? 2
        : name.startsWith(needle)
          ? 0
          : name.split(/\s+/).some((part) => part.startsWith(needle))
            ? 1
            : name.includes(needle)
              ? 2
              : -1;
      return { member, score };
    })
    .filter((entry) => entry.score >= 0)
    .sort(
      (a, b) =>
        a.score - b.score ||
        a.member.displayName.localeCompare(b.member.displayName),
    );
  return scored.slice(0, limit).map((entry) => entry.member);
}
