import { z } from "zod";

export const cardPrioritySchema = z.enum([
  "none",
  "low",
  "medium",
  "high",
  "urgent",
]);
export type CardPriority = z.infer<typeof cardPrioritySchema>;

export const notificationTypeSchema = z.enum([
  "mention",
  "assigned",
  "comment",
  "due_soon",
  "due_overdue",
  "ownership",
  "automation",
  "system",
]);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

export const notificationRecordSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  boardId: z.string().uuid().nullable(),
  cardId: z.string().uuid().nullable(),
  actorId: z.string().uuid().nullable(),
  actorName: z.string().nullable(),
  type: notificationTypeSchema,
  title: z.string(),
  body: z.string(),
  groupKey: z.string(),
  count: z.number().int().min(1),
  readAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type NotificationRecord = z.infer<typeof notificationRecordSchema>;

export const notificationPageSchema = z.object({
  items: z.array(notificationRecordSchema),
  unread: z.number().int().min(0),
  nextCursor: z.string().nullable(),
});
export type NotificationPage = z.infer<typeof notificationPageSchema>;

export const myTaskSchema = z.object({
  id: z.string().uuid(),
  boardId: z.string().uuid(),
  boardName: z.string(),
  columnId: z.string().uuid(),
  columnName: z.string(),
  title: z.string(),
  priority: cardPrioritySchema,
  startDate: z.string().datetime().nullable(),
  dueDate: z.string().datetime().nullable(),
  labels: z.array(z.string()),
  reason: z.enum(["assigned", "mentioned", "participating"]),
  updatedAt: z.string().datetime(),
});
export type MyTask = z.infer<typeof myTaskSchema>;

export const ownershipTransferSchema = z.object({
  id: z.string().uuid(),
  boardId: z.string().uuid(),
  fromUserId: z.string().uuid(),
  toUserId: z.string().uuid(),
  toName: z.string(),
  status: z.enum(["pending", "accepted", "cancelled", "expired"]),
  expiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});
export type OwnershipTransfer = z.infer<typeof ownershipTransferSchema>;

export const onboardingStateSchema = z.object({
  dismissed: z.boolean(),
  steps: z.record(z.string(), z.boolean()),
  locale: z.enum(["en", "es"]),
});
export type OnboardingState = z.infer<typeof onboardingStateSchema>;

/** The only onboarding steps the UI knows; anything else is rejected
 * instead of being stored forever in the preferences blob. */
export const ONBOARDING_STEP_KEYS = [
  "card",
  "invite",
  "template",
  "due",
] as const;

export const updatePreferencesSchema = z
  .object({
    locale: z.enum(["en", "es"]).optional(),
    onboardingDismissed: z.boolean().optional(),
    onboardingSteps: z
      .object({
        card: z.boolean().optional(),
        invite: z.boolean().optional(),
        template: z.boolean().optional(),
        due: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0);
