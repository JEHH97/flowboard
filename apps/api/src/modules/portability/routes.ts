import { stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  templateAutomationSchema,
  type BoardTemplate,
} from "@flowboard/shared";
import { db } from "../../platform/db/index.js";
import {
  boardAutomations,
  boardLabels,
  boards,
  cardComments,
  cardLabels,
  cardAttachments,
  cardCustomValues,
  cardDependencies,
  cardLinks,
  cards,
  checklists,
  checklistItems,
  customFields,
  columns,
  users,
} from "../../platform/db/schema.js";
import { badRequest, notFound } from "../../platform/errors.js";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import type { ApiConfig } from "../../platform/config.js";
import { ApiError } from "../../platform/errors.js";
import { createBoardForUserWithCardIds } from "../boards/service.js";
import { safeEntryName, writeZip, type ZipEntry } from "./zip.js";

const MAX_IMPORT_BYTES = 5_000_000;
/** Export ceilings: a clear 413 instead of unbounded memory/response. */
export const MAX_EXPORT_CARDS = 10_000;
export const MAX_EXPORT_COMMENTS = 50_000;
/** ZIP export ceilings: bounded work and response size per request. */
export const MAX_EXPORT_ZIP_FILES = 500;
export const MAX_EXPORT_ZIP_BYTES = 100 * 1024 * 1024;
/**
 * CSV formula injection guard: a cell starting with =, +, -, @, tab
 * or CR is executed as a formula by spreadsheet apps when the export
 * is opened. Prefixing a single quote forces text interpretation.
 */
export function escapeCsvCell(value: unknown): string {
  const text = String(value ?? "");
  const guarded =
    /^[=+\-@\t\r]/.test(text) || /^ +[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${guarded.replace(/"/g, '""')}"`;
}

/** Import anti-abuse: at most 10 board imports per user per hour. */
const importAttempts = new Map<string, number[]>();
function assertImportRate(user: string): void {
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  if (importAttempts.size > 1000)
    for (const [key, stamps] of importAttempts)
      if (!stamps.some((stamp) => stamp > now - windowMs))
        importAttempts.delete(key);
  const recent = (importAttempts.get(user) ?? []).filter(
    (stamp) => stamp > now - windowMs,
  );
  if (recent.length >= 10)
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "Too many board imports; try again later",
    );
  recent.push(now);
  importAttempts.set(user, recent);
}

const linkSchema = z.object({
  url: z
    .string()
    .trim()
    .url()
    .max(2048)
    .refine((v) => /^https?:\/\//i.test(v), "Only http(s) links"),
  title: z.string().trim().max(200).default(""),
});

async function exportBoard(boardId: string) {
  const [board] = await db
    .select()
    .from(boards)
    .where(eq(boards.id, boardId))
    .limit(1);
  if (!board) throw notFound("Board not found");
  const [cardCount, commentCount] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(cards)
      .innerJoin(columns, eq(cards.columnId, columns.id))
      .where(and(eq(columns.boardId, boardId), isNull(cards.archivedAt))),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(cardComments)
      .where(eq(cardComments.boardId, boardId)),
  ]);
  if (
    (cardCount[0]?.count ?? 0) > MAX_EXPORT_CARDS ||
    (commentCount[0]?.count ?? 0) > MAX_EXPORT_COMMENTS
  )
    throw new ApiError(
      413,
      "EXPORT_TOO_LARGE",
      `Board export is limited to ${MAX_EXPORT_CARDS} cards and ${MAX_EXPORT_COMMENTS} comments. Archive or split the board, or copy the database/uploads volume instead.`,
    );
  const [
    cols,
    labels,
    rules,
    comments,
    links,
    checks,
    groups,
    fields,
    values,
    deps,
    attachments,
  ] = await Promise.all([
    db
      .select()
      .from(columns)
      .where(and(eq(columns.boardId, boardId), isNull(columns.archivedAt)))
      .orderBy(asc(columns.order)),
    db.select().from(boardLabels).where(eq(boardLabels.boardId, boardId)),
    db
      .select()
      .from(boardAutomations)
      .where(eq(boardAutomations.boardId, boardId))
      .orderBy(asc(boardAutomations.position)),
    db
      .select({ comment: cardComments, authorName: users.displayName })
      .from(cardComments)
      .innerJoin(users, eq(users.id, cardComments.authorId))
      .where(eq(cardComments.boardId, boardId))
      .orderBy(asc(cardComments.createdAt)),
    db.select().from(cardLinks).where(eq(cardLinks.boardId, boardId)),
    db
      .select()
      .from(checklistItems)
      .where(eq(checklistItems.boardId, boardId))
      .orderBy(asc(checklistItems.order)),
    db
      .select()
      .from(checklists)
      .where(eq(checklists.boardId, boardId))
      .orderBy(asc(checklists.position)),
    db
      .select()
      .from(customFields)
      .where(eq(customFields.boardId, boardId))
      .orderBy(asc(customFields.position)),
    db
      .select()
      .from(cardCustomValues)
      .where(eq(cardCustomValues.boardId, boardId)),
    db
      .select()
      .from(cardDependencies)
      .where(eq(cardDependencies.boardId, boardId)),
    db
      .select()
      .from(cardAttachments)
      .where(eq(cardAttachments.boardId, boardId))
      .orderBy(asc(cardAttachments.createdAt)),
  ]);
  const cardRows = await db
    .select({
      card: cards,
      label: boardLabels.name,
      assigneeName: users.displayName,
    })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .leftJoin(cardLabels, eq(cardLabels.cardId, cards.id))
    .leftJoin(boardLabels, eq(boardLabels.id, cardLabels.labelId))
    .leftJoin(users, eq(users.id, cards.assigneeId))
    .where(and(eq(columns.boardId, boardId), isNull(cards.archivedAt)))
    .orderBy(asc(columns.order), asc(cards.order));
  const columnName = new Map(cols.map((c) => [c.id, c.name]));
  const labelName = new Map(labels.map((l) => [l.id, l.name]));
  // Group per card once instead of filtering every collection for
  // every card (was O(cards x comments/checks/links/…)).
  const groupBy = <T>(rows: T[], key: (row: T) => string) => {
    const map = new Map<string, T[]>();
    for (const row of rows) {
      const bucket = map.get(key(row));
      if (bucket) bucket.push(row);
      else map.set(key(row), [row]);
    }
    return map;
  };
  const checksByCard = groupBy(checks, (i) => i.cardId);
  const checksByGroup = groupBy(
    checks.filter((i) => i.checklistId),
    (i) => i.checklistId as string,
  );
  const commentsByCard = groupBy(comments, (c) => c.comment.cardId);
  const linksByCard = groupBy(links, (l) => l.cardId);
  const groupsByCard = groupBy(groups, (g) => g.cardId);
  const valuesByCard = groupBy(values, (v) => v.cardId);
  const attachmentsByCard = groupBy(attachments, (a) => a.cardId);
  const fieldName = new Map(fields.map((f) => [f.id, f.name]));
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of cardRows) {
    if (!byId.has(row.card.id)) {
      byId.set(row.card.id, {
        id: row.card.id,
        column: columnName.get(row.card.columnId),
        title: row.card.title,
        description: row.card.description ?? "",
        labels: [] as string[],
        priority: row.card.priority,
        startDate: row.card.startDate?.toISOString() ?? null,
        dueDate: row.card.dueDate?.toISOString() ?? null,
        assigneeName: row.assigneeName,
        checklist: (checksByCard.get(row.card.id) ?? []).map((i) => ({
          title: i.title,
          done: i.done,
        })),
        comments: (commentsByCard.get(row.card.id) ?? []).map((c) => ({
          authorName: c.authorName,
          body: c.comment.body,
          createdAt: c.comment.createdAt.toISOString(),
        })),
        links: (linksByCard.get(row.card.id) ?? []).map((l) => ({
          url: l.url,
          title: l.title,
        })),
        checklists: (groupsByCard.get(row.card.id) ?? []).map((g) => ({
          title: g.title,
          items: (checksByGroup.get(g.id) ?? []).map((i) => ({
            title: i.title,
            done: i.done,
          })),
        })),
        customValues: Object.fromEntries(
          (valuesByCard.get(row.card.id) ?? []).flatMap((v) => {
            const name = fieldName.get(v.fieldId);
            return name ? [[name, v.value]] : [];
          }),
        ),
        blockedByTitles: [] as string[],
        attachments: (attachmentsByCard.get(row.card.id) ?? []).map((a) => ({
          fileName: a.fileName,
          contentType: a.contentType,
          sizeBytes: a.sizeBytes,
          sha256: a.sha256,
        })),
      });
    }
    if (row.label) (byId.get(row.card.id)?.labels as string[]).push(row.label);
  }
  for (const dep of deps) {
    const card = byId.get(dep.cardId);
    const blocker = byId.get(dep.dependsOnCardId);
    if (card && blocker)
      (card.blockedByTitles as string[]).push(String(blocker.title));
  }
  const automations = rules.flatMap((rule) => {
    const trigger =
      rule.trigger.type === "card.entered_column"
        ? columnName.has(rule.trigger.columnId)
          ? {
              type: "card.entered_column",
              column: columnName.get(rule.trigger.columnId),
            }
          : null
        : rule.trigger.type.startsWith("checklist.") ||
            rule.trigger.type.startsWith("card.due_")
          ? { type: rule.trigger.type }
          : null;
    const action =
      rule.action.type === "move"
        ? columnName.has(rule.action.columnId)
          ? {
              type: "move",
              column: columnName.get(rule.action.columnId),
              position: rule.action.position,
            }
          : null
        : rule.action.type === "add_label"
          ? labelName.has(rule.action.labelId)
            ? { type: "add_label", label: labelName.get(rule.action.labelId) }
            : null
          : rule.action.type === "archive"
            ? { type: "archive" }
            : null;
    return trigger && action
      ? [
          {
            trigger,
            conditions: {
              column: rule.conditions.columnId
                ? (columnName.get(rule.conditions.columnId) ?? null)
                : null,
              label: rule.conditions.labelId
                ? (labelName.get(rule.conditions.labelId) ?? null)
                : null,
            },
            action,
            enabled: rule.enabled,
          },
        ]
      : [];
  });
  return {
    format: "flowboard-board/v1",
    exportedAt: new Date().toISOString(),
    board: { name: board.name },
    columns: cols.map((c) => ({ name: c.name, wipLimit: c.wipLimit })),
    labels: labels.map((l) => ({ name: l.name, color: l.color })),
    customFields: fields.map((f) => ({
      name: f.name,
      type: f.type,
      options: f.options,
    })),
    cards: [...byId.values()],
    automations,
  };
}

const importCardSchema = z.object({
  column: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(180),
  description: z.string().max(4000).default(""),
  labels: z.array(z.string().max(32)).max(12).default([]),
  priority: z.enum(["none", "low", "medium", "high", "urgent"]).default("none"),
  startDate: z.string().datetime().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  checklist: z
    .array(
      z.object({
        title: z.string().min(1).max(200),
        done: z.boolean().default(false),
      }),
    )
    .max(100)
    .default([]),
  comments: z
    .array(
      z.object({
        authorName: z.string().max(100).default("Imported"),
        body: z.string().min(1).max(4000),
      }),
    )
    .max(200)
    .default([]),
  links: z.array(linkSchema).max(50).default([]),
  checklists: z
    .array(
      z.object({
        title: z.string().min(1).max(100),
        items: z
          .array(
            z.object({
              title: z.string().min(1).max(200),
              done: z.boolean().default(false),
            }),
          )
          .max(100)
          .default([]),
      }),
    )
    .max(10)
    .default([]),
  customValues: z
    .record(
      z.string().min(1).max(60),
      z.union([z.string().max(500), z.number()]),
    )
    .default({}),
  blockedByTitles: z.array(z.string().min(1).max(180)).max(50).default([]),
  attachments: z
    .array(
      z.object({
        fileName: z.string().max(255),
        contentType: z.string().max(120),
        sizeBytes: z.number().int().min(0),
        sha256: z.string(),
      }),
    )
    .max(100)
    .default([]),
});
const importSchema = z.object({
  format: z.literal("flowboard-board/v1"),
  board: z.object({ name: z.string().trim().min(1).max(100) }),
  columns: z
    .array(
      z.union([
        z.string().min(1).max(80),
        z.object({
          name: z.string().min(1).max(80),
          wipLimit: z.number().int().min(1).max(10000).nullable().optional(),
        }),
      ]),
    )
    .min(1)
    .max(24),
  labels: z
    .array(
      z.object({
        name: z.string().min(1).max(32),
        color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
      }),
    )
    .max(32)
    .default([]),
  customFields: z
    .array(
      z.object({
        name: z.string().min(1).max(60),
        type: z.enum(["text", "number", "select", "date"]),
        options: z.array(z.string().max(80)).max(30).default([]),
      }),
    )
    .max(20)
    .default([]),
  cards: z.array(importCardSchema).max(2000).default([]),
  automations: z.array(z.unknown()).max(25).default([]),
});

function trelloToImport(input: Record<string, unknown>) {
  const lists = (Array.isArray(input.lists) ? input.lists : []) as Array<
    Record<string, unknown>
  >;
  const trelloCards = (Array.isArray(input.cards) ? input.cards : []) as Array<
    Record<string, unknown>
  >;
  const checklists = (
    Array.isArray(input.checklists) ? input.checklists : []
  ) as Array<Record<string, unknown>>;
  const labelDefs = (Array.isArray(input.labels) ? input.labels : []) as Array<
    Record<string, unknown>
  >;
  const listName = new Map(
    lists
      .filter((l) => !l.closed)
      .map((l) => [String(l.id), String(l.name ?? "List")]),
  );
  const colors: Record<string, string> = {
    green: "#3da35d",
    yellow: "#d97706",
    orange: "#ea580c",
    red: "#d64545",
    purple: "#8b5cf6",
    blue: "#3b82c4",
    sky: "#0ea5e9",
    lime: "#84cc16",
    pink: "#c0265c",
    black: "#334155",
  };
  const labels = labelDefs
    .filter((l) => l.name)
    .map((l) => ({
      name: String(l.name).slice(0, 32),
      color: colors[String(l.color)] ?? "#64748b",
    }));
  const checksByCard = new Map<
    string,
    Array<{ title: string; done: boolean }>
  >();
  for (const list of checklists) {
    const items = (
      Array.isArray(list.checkItems) ? list.checkItems : []
    ) as Array<Record<string, unknown>>;
    checksByCard.set(String(list.idCard), [
      ...(checksByCard.get(String(list.idCard)) ?? []),
      ...items.map((i) => ({
        title: String(i.name ?? "Item").slice(0, 200),
        done: i.state === "complete",
      })),
    ]);
  }
  return {
    format: "flowboard-board/v1" as const,
    board: {
      name: String(input.name ?? "Imported Trello board").slice(0, 100),
    },
    columns: [...listName.values()],
    labels,
    cards: trelloCards
      .filter((c) => !c.closed && listName.has(String(c.idList)))
      .slice(0, 2000)
      .map((c) => ({
        column: listName.get(String(c.idList)) as string,
        title: String(c.name ?? "Card").slice(0, 180),
        description: String(c.desc ?? "").slice(0, 4000),
        labels: (
          (Array.isArray(c.labels) ? c.labels : []) as Array<
            Record<string, unknown>
          >
        )
          .map((l) => String(l.name ?? ""))
          .filter(Boolean),
        priority: "none" as const,
        dueDate: typeof c.due === "string" ? c.due : null,
        checklist: checksByCard.get(String(c.id)) ?? [],
        comments: [],
        links: [],
      })),
    automations: [],
  };
}

async function importBoard(user: string, raw: unknown) {
  if (JSON.stringify(raw).length > MAX_IMPORT_BYTES)
    throw badRequest("Import file is too large");
  const isTrello =
    raw &&
    typeof raw === "object" &&
    "lists" in raw &&
    "cards" in raw &&
    !("format" in raw);
  const parsed = importSchema.parse(
    isTrello ? trelloToImport(raw as Record<string, unknown>) : raw,
  );
  const columnNames = parsed.columns.map((c) =>
    typeof c === "string" ? c : c.name,
  );
  parsed.cards.sort(
    (a, b) => columnNames.indexOf(a.column) - columnNames.indexOf(b.column),
  );
  const offset = (iso: string | null | undefined) =>
    iso
      ? Math.round((new Date(iso).getTime() - Date.now()) / 86_400_000)
      : null;
  const validCards = parsed.cards.filter((c) => columnNames.includes(c.column));
  // Automations are validated with the real template schema:
  // unknown trigger/action types are dropped, never mapped to a
  // different rule (an unknown action used to become "archive"),
  // references must resolve to imported columns/labels, and the
  // exported enabled flag is respected.
  const labelNames = new Set(parsed.labels.map((l) => l.name));
  const automations = parsed.automations.flatMap((raw) => {
    const rule = templateAutomationSchema.safeParse(raw);
    if (!rule.success) return [];
    const columnRefs = [
      rule.data.trigger.type === "card.entered_column"
        ? rule.data.trigger.column
        : null,
      rule.data.conditions.column,
      rule.data.action.type === "move" ? rule.data.action.column : null,
    ].filter((name): name is string => name !== null);
    const labelRefs = [
      rule.data.conditions.label,
      rule.data.action.type === "add_label" ? rule.data.action.label : null,
    ].filter((name): name is string => name !== null);
    if (
      columnRefs.some((name) => !columnNames.includes(name)) ||
      labelRefs.some((name) => !labelNames.has(name))
    )
      return [];
    return [rule.data];
  });
  const template: BoardTemplate = {
    id: "simple-kanban",
    version: 1,
    name: parsed.board.name.slice(0, 60),
    description: "Imported board",
    suggestedBoardName: parsed.board.name,
    accent: "#176c52",
    columns: parsed.columns,
    labels: parsed.labels,
    customFields: parsed.customFields,
    sampleCards: validCards.map((c) => ({
      column: c.column,
      title: c.title,
      description: c.description,
      labels: c.labels.filter((l) => parsed.labels.some((x) => x.name === l)),
      priority: c.priority,
      startOffsetDays: offset(c.startDate),
      dueOffsetDays: offset(c.dueDate),
      checklist: c.checklists.length ? [] : c.checklist.map((i) => i.title),
      checklists: c.checklists.map((g) => ({
        title: g.title,
        items: g.items.map((i) => i.title),
      })),
      customValues: c.customValues,
      blockedByTitles: c.blockedByTitles,
    })),
    automations,
  };
  const { board, cardIds } = await createBoardForUserWithCardIds(user, {
    name: parsed.board.name,
    templateOverride: template,
    includeSampleCards: true,
  });
  // Restore exact dates, checklist completion, comments and links,
  // paired by the ids creation returned (aligned with validCards),
  // never by position in a paginated snapshot.
  await db.transaction(async (tx) => {
    for (const [index, source] of validCards.entries()) {
      const targetId = cardIds[index];
      if (!targetId) continue;
      const target = { id: targetId };
      await tx
        .update(cards)
        .set({
          startDate: source.startDate ? new Date(source.startDate) : null,
          dueDate: source.dueDate ? new Date(source.dueDate) : null,
        })
        .where(eq(cards.id, target.id));
      for (const item of source.checklist.filter((i) => i.done))
        await tx
          .update(checklistItems)
          .set({ done: true, doneBy: user, doneAt: new Date() })
          .where(
            and(
              eq(checklistItems.cardId, target.id),
              eq(checklistItems.title, item.title),
            ),
          );
      for (const group of source.checklists)
        for (const item of group.items.filter((i) => i.done))
          await tx
            .update(checklistItems)
            .set({ done: true, doneBy: user, doneAt: new Date() })
            .where(
              and(
                eq(checklistItems.cardId, target.id),
                eq(checklistItems.title, item.title),
              ),
            );
      for (const comment of source.comments)
        await tx.insert(cardComments).values({
          cardId: target.id,
          boardId: board.id,
          authorId: user,
          body: `**${comment.authorName}** (imported): ${comment.body}`.slice(
            0,
            4000,
          ),
        });
      for (const link of source.links)
        await tx.insert(cardLinks).values({
          boardId: board.id,
          cardId: target.id,
          url: link.url,
          title: link.title,
          createdBy: user,
        });
    }
  });
  return board;
}

export function registerPortabilityRoutes(
  app: FastifyInstance,
  config: ApiConfig,
) {
  app.get(
    "/boards/:boardId/export.json",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as { boardId: string };
      // Export exfiltrates the whole board: editor or above.
      await requireRole(userId(request), boardId, "update");
      const data = await exportBoard(boardId);
      reply.header(
        "content-disposition",
        `attachment; filename="${data.board.name.replace(/[^a-z0-9-_]+/gi, "-")}.flowboard.json"`,
      );
      return data;
    },
  );
  app.get(
    "/boards/:boardId/export.zip",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as { boardId: string };
      await requireRole(userId(request), boardId, "update");
      const data = await exportBoard(boardId);
      const rows = await db
        .select()
        .from(cardAttachments)
        .where(eq(cardAttachments.boardId, boardId))
        .orderBy(asc(cardAttachments.createdAt));
      const live = rows.filter(
        (row) => !row.expiresAt || row.expiresAt > new Date(),
      );
      if (live.length > MAX_EXPORT_ZIP_FILES)
        throw new ApiError(
          413,
          "EXPORT_TOO_LARGE",
          `Board has ${live.length} attachments; ZIP export is limited to ${MAX_EXPORT_ZIP_FILES} files. Export the JSON instead and copy the uploads volume.`,
        );
      const totalBytes = live.reduce((sum, row) => sum + row.sizeBytes, 0);
      if (totalBytes > MAX_EXPORT_ZIP_BYTES)
        throw new ApiError(
          413,
          "EXPORT_TOO_LARGE",
          "Attachments exceed the 100 MB ZIP export limit. Export the JSON instead and copy the uploads volume.",
        );
      const root = resolve(config.uploadDir);
      const entries: ZipEntry[] = [];
      const missing: string[] = [];
      const pathByKey = new Map<string, string[]>();
      for (const row of live) {
        const target = resolve(join(root, row.storageKey));
        const info = target.startsWith(root + sep)
          ? await stat(target).catch(() => null)
          : null;
        if (!info?.isFile()) {
          missing.push(row.fileName);
          continue;
        }
        const entryName = `attachments/${row.cardId}/${row.id}-${safeEntryName(row.fileName)}`;
        entries.push({ name: entryName, filePath: target });
        const key = `${row.cardId}:${row.sha256}:${row.fileName}`;
        pathByKey.set(key, [...(pathByKey.get(key) ?? []), entryName]);
      }
      // board.json inside the ZIP points each attachment at its file.
      for (const card of data.cards as Array<Record<string, unknown>>) {
        for (const attachment of card.attachments as Array<
          Record<string, unknown>
        >) {
          const key = `${String(card.id)}:${String(attachment.sha256)}:${String(attachment.fileName)}`;
          const paths = pathByKey.get(key);
          attachment.path = paths?.shift() ?? null;
        }
      }
      const readme = [
        `Flowboard export: ${data.board.name}`,
        "",
        "board.json contains the full board (same format as the JSON",
        "export). Attachment files live under attachments/<cardId>/ and",
        "each attachment in board.json names its path, content type,",
        "size and sha256.",
        ...(missing.length
          ? [
              "",
              `Missing on disk at export time (${missing.length}):`,
              ...missing.map((name) => `- ${name}`),
            ]
          : []),
        "",
      ].join("\n");
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${data.board.name.replace(/[^a-z0-9-_]+/gi, "-")}.flowboard.zip"`,
        "x-content-type-options": "nosniff",
      });
      try {
        await writeZip(
          [
            { name: "README.txt", data: Buffer.from(readme, "utf8") },
            {
              name: "board.json",
              data: Buffer.from(JSON.stringify(data, null, 2), "utf8"),
            },
            ...entries,
          ],
          async (chunk) => {
            if (!reply.raw.write(chunk))
              await new Promise<void>((resolveDrain) =>
                reply.raw.once("drain", resolveDrain),
              );
          },
        );
      } finally {
        reply.raw.end();
      }
      return reply;
    },
  );
  app.get(
    "/boards/:boardId/export.csv",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as { boardId: string };
      await requireRole(userId(request), boardId, "update");
      const data = await exportBoard(boardId);
      const esc = escapeCsvCell;
      const fieldNames = (data.customFields as Array<{ name: string }>).map(
        (f) => f.name,
      );
      const lines = [
        [
          "title",
          "column",
          "labels",
          "priority",
          "start_date",
          "due_date",
          "assignee",
          "description",
          ...fieldNames,
        ]
          .map(esc)
          .join(","),
      ];
      for (const card of data.cards as Array<Record<string, unknown>>)
        lines.push(
          [
            card.title,
            card.column,
            (card.labels as string[]).join(";"),
            card.priority,
            card.startDate,
            card.dueDate,
            card.assigneeName,
            card.description,
            ...fieldNames.map(
              (name) =>
                (card.customValues as Record<string, unknown>)?.[name] ?? "",
            ),
          ]
            .map(esc)
            .join(","),
        );
      reply.header("content-type", "text/csv; charset=utf-8");
      reply.header(
        "content-disposition",
        `attachment; filename="${data.board.name.replace(/[^a-z0-9-_]+/gi, "-")}.csv"`,
      );
      return lines.join("\n");
    },
  );
  app.post("/boards/import", authenticate, async (request, reply) => {
    assertImportRate(userId(request));
    try {
      const board = await importBoard(userId(request), request.body);
      return reply.code(201).send(board);
    } catch (error) {
      if (error instanceof z.ZodError) throw badRequest("Invalid import file");
      throw error;
    }
  });
  app.get(
    "/boards/:boardId/cards/:cardId/links",
    authenticate,
    async (request) => {
      const { boardId, cardId } = request.params as {
        boardId: string;
        cardId: string;
      };
      await requireRole(userId(request), boardId, "read");
      return db
        .select()
        .from(cardLinks)
        .where(
          and(eq(cardLinks.boardId, boardId), eq(cardLinks.cardId, cardId)),
        )
        .orderBy(asc(cardLinks.createdAt));
    },
  );
  app.post(
    "/boards/:boardId/cards/:cardId/links",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId } = request.params as {
        boardId: string;
        cardId: string;
      };
      const user = userId(request);
      await requireRole(user, boardId, "update");
      const parsed = parseBody(linkSchema, request.body, "Invalid link");
      // The card must belong to this board: otherwise a member of
      // board A could attach links to a card on board B.
      const [card] = await db
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(cards.columnId, columns.id))
        .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
        .limit(1);
      if (!card) throw notFound("Card not found");
      const row = await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`card-links:${cardId}`}))`,
        );
        const [countRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(cardLinks)
          .where(
            and(eq(cardLinks.boardId, boardId), eq(cardLinks.cardId, cardId)),
          );
        if ((countRow?.count ?? 0) >= 50)
          throw badRequest(
            "A card can have at most 50 links (the maximum). Delete one before adding more.",
          );
        const [created] = await tx
          .insert(cardLinks)
          .values({ boardId, cardId, ...parsed, createdBy: user })
          .returning();
        if (!created) throw new Error("Could not create link");
        return created;
      });
      return reply.code(201).send(row);
    },
  );
  app.delete(
    "/boards/:boardId/cards/:cardId/links/:linkId",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId, linkId } = request.params as {
        boardId: string;
        cardId: string;
        linkId: string;
      };
      await requireRole(userId(request), boardId, "update");
      await db
        .delete(cardLinks)
        .where(
          and(
            eq(cardLinks.id, linkId),
            eq(cardLinks.boardId, boardId),
            eq(cardLinks.cardId, cardId),
          ),
        );
      return reply.code(204).send();
    },
  );
}
