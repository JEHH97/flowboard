import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { and, asc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  createChecklistGroupSchema,
  createCustomFieldSchema,
  createDependencySchema,
  dependencyWouldCycle,
  setCustomFieldValueSchema,
  validateCustomFieldValue,
  type ActivityAction,
  type ActivityEntityType,
} from "@flowboard/shared";
import type { ApiConfig } from "../../platform/config.js";
import { db, type Executor } from "../../platform/db/index.js";
import {
  boards,
  cardAttachments,
  cardCustomValues,
  cardDependencies,
  cards,
  checklists,
  columns,
  customFields,
} from "../../platform/db/schema.js";
import {
  ApiError,
  badRequest,
  conflict,
  notFound,
} from "../../platform/errors.js";
import {
  authenticate,
  parseBody,
  requireNotDemoAccount,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import {
  finalizePendingMutations,
  publishFinalizedMutations,
} from "../activity/service.js";
import type { RealtimeHub } from "../../platform/realtime/hub.js";

type Params = {
  boardId: string;
  cardId?: string;
  fieldId?: string;
  attachmentId?: string;
  dependsOnCardId?: string;
  groupId?: string;
};

const ALLOWED_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/zip",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

/**
 * Magic-byte sniffing for the allowlisted types: the declared
 * Content-Type is client-controlled, so an HTML payload labelled
 * image/png (or text/plain) must be rejected instead of stored and
 * later served back. Text types additionally reject markup-looking
 * bodies and NUL bytes. Office formats are ZIP containers.
 */
export function attachmentBodyMatchesType(
  contentType: string,
  body: Buffer,
): boolean {
  const startsWith = (bytes: number[]) =>
    body.length >= bytes.length &&
    bytes.every((byte, index) => body[index] === byte);
  const ascii = (text: string) =>
    body.subarray(0, text.length).toString("latin1") === text;
  switch (contentType) {
    case "image/png":
      return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWith([0xff, 0xd8, 0xff]);
    case "image/gif":
      return ascii("GIF87a") || ascii("GIF89a");
    case "image/webp":
      return (
        ascii("RIFF") && body.subarray(8, 12).toString("latin1") === "WEBP"
      );
    case "application/pdf":
      return ascii("%PDF-");
    case "application/zip":
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      return (
        startsWith([0x50, 0x4b, 0x03, 0x04]) ||
        startsWith([0x50, 0x4b, 0x05, 0x06]) ||
        startsWith([0x50, 0x4b, 0x07, 0x08])
      );
    case "text/plain":
    case "text/csv":
    case "text/markdown": {
      if (body.includes(0)) return false;
      const head = body
        .subarray(0, 512)
        .toString("utf8")
        .replace(/^\uFEFF/, "")
        .trimStart()
        .toLowerCase();
      return !/^<(?:!doctype|html|head|body|script|svg|iframe|math|\?xml)/.test(
        head,
      );
    }
    default:
      return false;
  }
}

async function requireCard(
  executor: Executor,
  boardId: string,
  cardId: string,
) {
  const [card] = await executor
    .select({
      id: cards.id,
      title: cards.title,
      columnId: cards.columnId,
      archivedAt: cards.archivedAt,
    })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
    .limit(1);
  if (!card) throw notFound("Card not found");
  return card;
}

async function recordRich(
  tx: Executor,
  input: {
    boardId: string;
    actorId: string;
    cardId: string | null;
    kind: "attachment" | "dependency" | "custom_field" | "checklist_group";
    entityType: ActivityEntityType;
    entityId: string;
    action: ActivityAction;
    metadata: Record<string, string | number | boolean | null | string[]>;
  },
) {
  return finalizePendingMutations(tx, input.boardId, [
    {
      event: { type: "rich.updated", cardId: input.cardId, kind: input.kind },
      activity: {
        boardId: input.boardId,
        actorId: input.actorId,
        entityType: input.entityType,
        entityId: input.entityId,
        action: input.action,
        metadata: { ...input.metadata, cardId: input.cardId },
      },
    },
  ]);
}

function publicAttachment(row: typeof cardAttachments.$inferSelect) {
  return {
    id: row.id,
    boardId: row.boardId,
    cardId: row.cardId,
    fileName: row.fileName,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
function publicField(row: typeof customFields.$inferSelect) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function registerRichCardRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  realtime: RealtimeHub,
) {
  // Raw upload bodies only for the attachment endpoint; JSON remains default.
  app.addContentTypeParser(
    [...ALLOWED_TYPES, "application/octet-stream"],
    { parseAs: "buffer", bodyLimit: Math.max(config.attachmentMaxBytes, 1) },
    (_request, body, done) => done(null, body),
  );

  app.get("/boards/:boardId/custom-fields", authenticate, async (request) => {
    const { boardId } = request.params as Params;
    await requireRole(userId(request), boardId, "read");
    const rows = await db
      .select()
      .from(customFields)
      .where(eq(customFields.boardId, boardId))
      .orderBy(asc(customFields.position), asc(customFields.id));
    return rows.map(publicField);
  });

  app.post(
    "/boards/:boardId/custom-fields",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as Params;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const parsed = parseBody(
        createCustomFieldSchema,
        request.body,
        "Invalid custom field",
      );
      const result = await db.transaction(async (tx) => {
        const [count] = await tx
          .select({
            count: sql<number>`count(*)::int`,
            max: sql<number | null>`max(${customFields.position})`,
          })
          .from(customFields)
          .where(eq(customFields.boardId, boardId));
        if ((count?.count ?? 0) >= 20)
          throw badRequest("A board can have at most 20 custom fields");
        const [row] = await tx
          .insert(customFields)
          .values({ boardId, ...parsed, position: (count?.max ?? 0) + 1024 })
          .returning()
          .catch(() => {
            throw conflict("A custom field with that name already exists");
          });
        if (!row) throw new Error("Could not create custom field");
        const events = await recordRich(tx, {
          boardId,
          actorId: actor,
          cardId: null,
          kind: "custom_field",
          entityType: "custom_field",
          entityId: row.id,
          action: "custom_field.created",
          metadata: { name: row.name, title: row.name },
        });
        return { row, events };
      });
      await publishFinalizedMutations(realtime, boardId, actor, result.events);
      return reply.code(201).send(publicField(result.row));
    },
  );

  app.delete(
    "/boards/:boardId/custom-fields/:fieldId",
    authenticate,
    async (request, reply) => {
      const { boardId, fieldId } = request.params as Required<Params>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const events = await db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(customFields)
          .where(
            and(
              eq(customFields.id, fieldId),
              eq(customFields.boardId, boardId),
            ),
          )
          .limit(1);
        if (!row) throw notFound("Custom field not found");
        await tx.delete(customFields).where(eq(customFields.id, fieldId));
        return recordRich(tx, {
          boardId,
          actorId: actor,
          cardId: null,
          kind: "custom_field",
          entityType: "custom_field",
          entityId: fieldId,
          action: "custom_field.deleted",
          metadata: { name: row.name, title: row.name },
        });
      });
      await publishFinalizedMutations(realtime, boardId, actor, events);
      return reply.code(204).send();
    },
  );

  app.put(
    "/boards/:boardId/cards/:cardId/custom-fields/:fieldId",
    authenticate,
    async (request) => {
      const { boardId, cardId, fieldId } = request.params as Required<Params>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const parsed = parseBody(
        setCustomFieldValueSchema,
        request.body,
        "Invalid custom field value",
      );
      const result = await db.transaction(async (tx) => {
        const card = await requireCard(tx, boardId, cardId);
        const [field] = await tx
          .select()
          .from(customFields)
          .where(
            and(
              eq(customFields.id, fieldId),
              eq(customFields.boardId, boardId),
            ),
          )
          .limit(1);
        if (!field) throw notFound("Custom field not found");
        const error = validateCustomFieldValue(field, parsed.value);
        if (error) throw badRequest(error);
        if (parsed.value === null || parsed.value === "") {
          await tx
            .delete(cardCustomValues)
            .where(
              and(
                eq(cardCustomValues.cardId, cardId),
                eq(cardCustomValues.fieldId, fieldId),
              ),
            );
        } else {
          await tx
            .insert(cardCustomValues)
            .values({ cardId, fieldId, boardId, value: parsed.value })
            .onConflictDoUpdate({
              target: [cardCustomValues.cardId, cardCustomValues.fieldId],
              set: { value: parsed.value, updatedAt: new Date() },
            });
        }
        const events = await recordRich(tx, {
          boardId,
          actorId: actor,
          cardId,
          kind: "custom_field",
          entityType: "custom_field",
          entityId: fieldId,
          action: "custom_field.updated",
          metadata: { name: field.name, title: card.title },
        });
        return { value: parsed.value, events };
      });
      await publishFinalizedMutations(realtime, boardId, actor, result.events);
      return { fieldId, value: result.value };
    },
  );

  app.get(
    "/boards/:boardId/cards/:cardId/dependencies",
    authenticate,
    async (request) => {
      const { boardId, cardId } = request.params as Required<Params>;
      await requireRole(userId(request), boardId, "read");
      await requireCard(db, boardId, cardId);
      const rows = await db
        .select({
          dep: cardDependencies,
          title: cards.title,
          columnId: cards.columnId,
          columnName: columns.name,
          archivedAt: cards.archivedAt,
        })
        .from(cardDependencies)
        .innerJoin(cards, eq(cards.id, cardDependencies.dependsOnCardId))
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(
          and(
            eq(cardDependencies.boardId, boardId),
            eq(cardDependencies.cardId, cardId),
          ),
        )
        .orderBy(asc(cards.title));
      return rows.map((r) => ({
        cardId: r.dep.cardId,
        dependsOnCardId: r.dep.dependsOnCardId,
        title: r.title,
        columnId: r.columnId,
        columnName: r.columnName,
        archivedAt: r.archivedAt?.toISOString() ?? null,
        createdAt: r.dep.createdAt.toISOString(),
      }));
    },
  );

  app.post(
    "/boards/:boardId/cards/:cardId/dependencies",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId } = request.params as Required<Params>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const parsed = parseBody(
        createDependencySchema,
        request.body,
        "Invalid dependency",
      );
      const result = await db.transaction(async (tx) => {
        // Serialise dependency writes per board so two concurrent
        // inserts cannot each pass the cycle check and close a
        // loop together.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`dependencies:${boardId}`}))`,
        );
        const card = await requireCard(tx, boardId, cardId);
        const blocker = await requireCard(tx, boardId, parsed.dependsOnCardId);
        const [depCount] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(cardDependencies)
          .where(
            and(
              eq(cardDependencies.boardId, boardId),
              eq(cardDependencies.cardId, cardId),
            ),
          );
        if ((depCount?.count ?? 0) >= 50)
          throw badRequest(
            "A card can depend on at most 50 other cards (the maximum).",
          );
        const edges = await tx
          .select({
            cardId: cardDependencies.cardId,
            dependsOnCardId: cardDependencies.dependsOnCardId,
          })
          .from(cardDependencies)
          .where(eq(cardDependencies.boardId, boardId));
        if (dependencyWouldCycle(edges, cardId, parsed.dependsOnCardId))
          throw badRequest("That dependency would create a cycle");
        await tx
          .insert(cardDependencies)
          .values({
            boardId,
            cardId,
            dependsOnCardId: parsed.dependsOnCardId,
            createdBy: actor,
          })
          .onConflictDoNothing();
        const events = await recordRich(tx, {
          boardId,
          actorId: actor,
          cardId,
          kind: "dependency",
          entityType: "dependency",
          entityId: cardId,
          action: "dependency.created",
          metadata: {
            title: card.title,
            dependsOnTitle: blocker.title,
            dependsOnCardId: blocker.id,
          },
        });
        return events;
      });
      await publishFinalizedMutations(realtime, boardId, actor, result);
      return reply
        .code(201)
        .send({ cardId, dependsOnCardId: parsed.dependsOnCardId });
    },
  );

  app.delete(
    "/boards/:boardId/cards/:cardId/dependencies/:dependsOnCardId",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId, dependsOnCardId } =
        request.params as Required<Params>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const events = await db.transaction(async (tx) => {
        const card = await requireCard(tx, boardId, cardId);
        const blocker = await requireCard(tx, boardId, dependsOnCardId).catch(
          () => null,
        );
        await tx
          .delete(cardDependencies)
          .where(
            and(
              eq(cardDependencies.boardId, boardId),
              eq(cardDependencies.cardId, cardId),
              eq(cardDependencies.dependsOnCardId, dependsOnCardId),
            ),
          );
        return recordRich(tx, {
          boardId,
          actorId: actor,
          cardId,
          kind: "dependency",
          entityType: "dependency",
          entityId: cardId,
          action: "dependency.deleted",
          metadata: {
            title: card.title,
            dependsOnTitle: blocker?.title ?? null,
            dependsOnCardId,
          },
        });
      });
      await publishFinalizedMutations(realtime, boardId, actor, events);
      return reply.code(204).send();
    },
  );

  app.post(
    "/boards/:boardId/cards/:cardId/checklist-groups",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId } = request.params as Required<Params>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const parsed = parseBody(
        createChecklistGroupSchema,
        request.body,
        "Invalid checklist",
      );
      const result = await db.transaction(async (tx) => {
        const card = await requireCard(tx, boardId, cardId);
        const [agg] = await tx
          .select({
            count: sql<number>`count(*)::int`,
            max: sql<number | null>`max(${checklists.position})`,
          })
          .from(checklists)
          .where(eq(checklists.cardId, cardId));
        if ((agg?.count ?? 0) >= 10)
          throw badRequest("A card can have at most 10 checklists");
        const [row] = await tx
          .insert(checklists)
          .values({
            cardId,
            boardId,
            title: parsed.title,
            position: (agg?.max ?? 0) + 1024,
          })
          .returning();
        if (!row) throw new Error("Could not create checklist");
        const events = await recordRich(tx, {
          boardId,
          actorId: actor,
          cardId,
          kind: "checklist_group",
          entityType: "checklist",
          entityId: row.id,
          action: "checklist.created",
          metadata: { title: card.title, itemTitle: row.title },
        });
        return { row, events };
      });
      await publishFinalizedMutations(realtime, boardId, actor, result.events);
      return reply.code(201).send({
        ...result.row,
        createdAt: result.row.createdAt.toISOString(),
        updatedAt: result.row.updatedAt.toISOString(),
      });
    },
  );

  app.delete(
    "/boards/:boardId/cards/:cardId/checklist-groups/:groupId",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId, groupId } = request.params as Required<Params>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const events = await db.transaction(async (tx) => {
        const card = await requireCard(tx, boardId, cardId);
        const [row] = await tx
          .select()
          .from(checklists)
          .where(
            and(
              eq(checklists.id, groupId),
              eq(checklists.cardId, cardId),
              eq(checklists.boardId, boardId),
            ),
          )
          .limit(1);
        if (!row) throw notFound("Checklist not found");
        await tx.delete(checklists).where(eq(checklists.id, groupId));
        return recordRich(tx, {
          boardId,
          actorId: actor,
          cardId,
          kind: "checklist_group",
          entityType: "checklist",
          entityId: groupId,
          action: "checklist.deleted",
          metadata: { title: card.title, itemTitle: row.title },
        });
      });
      await publishFinalizedMutations(realtime, boardId, actor, events);
      return reply.code(204).send();
    },
  );

  app.get(
    "/boards/:boardId/cards/:cardId/attachments",
    authenticate,
    async (request) => {
      const { boardId, cardId } = request.params as Required<Params>;
      await requireRole(userId(request), boardId, "read");
      await requireCard(db, boardId, cardId);
      const rows = await db
        .select()
        .from(cardAttachments)
        .where(
          and(
            eq(cardAttachments.boardId, boardId),
            eq(cardAttachments.cardId, cardId),
          ),
        )
        .orderBy(asc(cardAttachments.createdAt));
      return rows
        .filter((r) => !r.expiresAt || r.expiresAt > new Date())
        .map(publicAttachment);
    },
  );

  app.post(
    "/boards/:boardId/cards/:cardId/attachments",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId } = request.params as Required<Params>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      if (!config.attachmentsEnabled || config.demoMode)
        throw new ApiError(
          403,
          "ATTACHMENTS_DISABLED",
          "File attachments are disabled on this instance",
        );
      // Even with demo mode off, a leftover sandbox/showcase
      // session never uploads files.
      await requireNotDemoAccount(actor);
      const body = request.body;
      if (!Buffer.isBuffer(body) || body.length === 0)
        throw badRequest("Upload a file as the request body");
      if (body.length > config.attachmentMaxBytes)
        throw badRequest("File is too large");
      const contentType =
        String(request.headers["content-type"] ?? "application/octet-stream")
          .split(";")[0]
          ?.trim() ?? "";
      if (!ALLOWED_TYPES.has(contentType))
        throw badRequest("That file type is not allowed");
      if (!attachmentBodyMatchesType(contentType, body))
        throw badRequest("File contents do not match the declared type");
      let rawName: string;
      try {
        rawName = decodeURIComponent(
          String(request.headers["x-file-name"] ?? "attachment"),
        );
      } catch {
        throw badRequest("Invalid file name encoding");
      }
      const fileName =
        basename(rawName)
          .split("")
          .filter((ch) => ch.charCodeAt(0) >= 32)
          .join("")
          .slice(0, 255) || "attachment";
      await requireCard(db, boardId, cardId);
      const id = randomUUID();
      const storageKey = `${boardId}/${cardId}/${id}`;
      const root = resolve(config.uploadDir);
      const target = resolve(join(root, storageKey));
      if (!target.startsWith(root + sep))
        throw badRequest("Invalid storage path");
      await mkdir(join(root, boardId, cardId), { recursive: true });
      await writeFile(target, body, { flag: "wx" });
      try {
        const result = await db.transaction(async (tx) => {
          const card = await requireCard(tx, boardId, cardId);
          // Quota inside the transaction under the board row lock:
          // concurrent uploads serialise here, so the cap cannot be
          // raced past by parallel requests checking stale usage.
          const [board] = await tx
            .select({ id: boards.id })
            .from(boards)
            .where(eq(boards.id, boardId))
            .limit(1)
            .for("update");
          if (!board) throw notFound("Board not found");
          const [usage] = await tx
            .select({
              total: sql<number>`coalesce(sum(${cardAttachments.sizeBytes}),0)::bigint`,
            })
            .from(cardAttachments)
            .where(eq(cardAttachments.boardId, boardId));
          if (
            Number(usage?.total ?? 0) + body.length >
            config.attachmentQuotaBytesPerBoard
          )
            throw badRequest("Board attachment quota exceeded");
          const [row] = await tx
            .insert(cardAttachments)
            .values({
              id,
              boardId,
              cardId,
              fileName,
              contentType,
              sizeBytes: body.length,
              sha256: createHash("sha256").update(body).digest("hex"),
              storageKey,
              uploadedBy: actor,
              expiresAt: null,
            })
            .returning();
          if (!row) throw new Error("Could not save attachment");
          const events = await recordRich(tx, {
            boardId,
            actorId: actor,
            cardId,
            kind: "attachment",
            entityType: "attachment",
            entityId: row.id,
            action: "attachment.created",
            metadata: { name: fileName, title: card.title },
          });
          return { row, events };
        });
        await publishFinalizedMutations(
          realtime,
          boardId,
          actor,
          result.events,
        );
        return reply.code(201).send(publicAttachment(result.row));
      } catch (error) {
        await rm(target, { force: true });
        throw error;
      }
    },
  );

  app.get(
    "/boards/:boardId/cards/:cardId/attachments/:attachmentId/download",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId, attachmentId } =
        request.params as Required<Params>;
      await requireRole(userId(request), boardId, "read");
      const [row] = await db
        .select()
        .from(cardAttachments)
        .where(
          and(
            eq(cardAttachments.id, attachmentId),
            eq(cardAttachments.boardId, boardId),
            eq(cardAttachments.cardId, cardId),
          ),
        )
        .limit(1);
      if (!row || (row.expiresAt && row.expiresAt <= new Date()))
        throw notFound("Attachment not found");
      const root = resolve(config.uploadDir);
      const target = resolve(join(root, row.storageKey));
      if (!target.startsWith(root + sep))
        throw notFound("Attachment not found");
      const info = await stat(target).catch(() => null);
      if (!info?.isFile()) throw notFound("Attachment file is missing");
      reply.header("content-type", row.contentType);
      reply.header("content-length", String(info.size));
      reply.header(
        "content-disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(row.fileName)}`,
      );
      reply.header("x-content-type-options", "nosniff");
      // User-uploaded bytes must never execute in this origin,
      // even if a browser sniffs or renders them inline.
      reply.header("content-security-policy", "default-src 'none'; sandbox");
      return reply.send(createReadStream(target));
    },
  );

  app.delete(
    "/boards/:boardId/cards/:cardId/attachments/:attachmentId",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId, attachmentId } =
        request.params as Required<Params>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const result = await db.transaction(async (tx) => {
        const card = await requireCard(tx, boardId, cardId);
        const [row] = await tx
          .select()
          .from(cardAttachments)
          .where(
            and(
              eq(cardAttachments.id, attachmentId),
              eq(cardAttachments.boardId, boardId),
              eq(cardAttachments.cardId, cardId),
            ),
          )
          .limit(1);
        if (!row) throw notFound("Attachment not found");
        await tx
          .delete(cardAttachments)
          .where(eq(cardAttachments.id, attachmentId));
        const events = await recordRich(tx, {
          boardId,
          actorId: actor,
          cardId,
          kind: "attachment",
          entityType: "attachment",
          entityId: attachmentId,
          action: "attachment.deleted",
          metadata: { name: row.fileName, title: card.title },
        });
        return { row, events };
      });
      const root = resolve(config.uploadDir);
      const target = resolve(join(root, result.row.storageKey));
      if (target.startsWith(root + sep)) await rm(target, { force: true });
      await publishFinalizedMutations(realtime, boardId, actor, result.events);
      return reply.code(204).send();
    },
  );
}
