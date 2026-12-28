import { z } from "zod";

export const customFieldTypeSchema = z.enum([
  "text",
  "number",
  "select",
  "date",
]);
export type CustomFieldType = z.infer<typeof customFieldTypeSchema>;

export const customFieldRecordSchema = z.object({
  id: z.string().uuid(),
  boardId: z.string().uuid(),
  name: z.string().trim().min(1).max(60),
  type: customFieldTypeSchema,
  options: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  position: z.number(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type CustomFieldRecord = z.infer<typeof customFieldRecordSchema>;

export const createCustomFieldSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    type: customFieldTypeSchema,
    options: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  })
  .superRefine((value, ctx) => {
    if (value.type === "select" && value.options.length === 0)
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "Select fields need options",
      });
    if (value.type !== "select" && value.options.length > 0)
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "Only select fields have options",
      });
  });
export type CreateCustomField = z.infer<typeof createCustomFieldSchema>;

export const customFieldValueSchema = z.union([
  z.string().max(500),
  z.number().finite(),
  z.null(),
]);
export type CustomFieldValue = z.infer<typeof customFieldValueSchema>;

export const setCustomFieldValueSchema = z.object({
  value: customFieldValueSchema,
});

export function validateCustomFieldValue(
  field: Pick<CustomFieldRecord, "type" | "options">,
  value: CustomFieldValue,
): string | null {
  if (value === null || value === "") return null;
  if (field.type === "number")
    return typeof value === "number" && Number.isFinite(value)
      ? null
      : "Value must be a number";
  if (typeof value !== "string") return "Value must be text";
  if (field.type === "date")
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
      ? null
      : "Value must be a date";
  if (field.type === "select")
    return field.options.includes(value)
      ? null
      : "Value must be one of the options";
  return null;
}

export const dependencyRecordSchema = z.object({
  cardId: z.string().uuid(),
  dependsOnCardId: z.string().uuid(),
  title: z.string(),
  columnId: z.string().uuid(),
  columnName: z.string(),
  archivedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type DependencyRecord = z.infer<typeof dependencyRecordSchema>;
export const createDependencySchema = z.object({
  dependsOnCardId: z.string().uuid(),
});

/** Pure cycle check over cardId -> dependsOn edges. */
export function dependencyWouldCycle(
  edges: ReadonlyArray<{ cardId: string; dependsOnCardId: string }>,
  cardId: string,
  dependsOnCardId: string,
): boolean {
  if (cardId === dependsOnCardId) return true;
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    const list = next.get(edge.cardId) ?? [];
    list.push(edge.dependsOnCardId);
    next.set(edge.cardId, list);
  }
  const stack = [dependsOnCardId];
  const seen = new Set<string>();
  while (stack.length) {
    const current = stack.pop() as string;
    if (current === cardId) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    stack.push(...(next.get(current) ?? []));
  }
  return false;
}

export const attachmentRecordSchema = z.object({
  id: z.string().uuid(),
  boardId: z.string().uuid(),
  cardId: z.string().uuid(),
  fileName: z.string().min(1).max(255),
  contentType: z.string().min(1).max(120),
  sizeBytes: z.number().int().min(0),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type AttachmentRecord = z.infer<typeof attachmentRecordSchema>;

export const checklistGroupRecordSchema = z.object({
  id: z.string().uuid(),
  cardId: z.string().uuid(),
  boardId: z.string().uuid(),
  title: z.string().trim().min(1).max(100),
  position: z.number(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ChecklistGroupRecord = z.infer<typeof checklistGroupRecordSchema>;
export const createChecklistGroupSchema = z.object({
  title: z.string().trim().min(1).max(100),
});
