import { z } from "zod";
import { notificationSchema, InfoMentorError } from "./session.js";

export const attendanceDetailRequestSchema = z
  .object({ notificationId: z.number().int().positive().safe() })
  .strict();
export type AttendanceDetailRequest = z.infer<typeof attendanceDetailRequestSchema>;
const text = z.string().nullable();
export const absenceRecordSchema = z.object({
  id: z.number().int().positive().safe(),
  shortDate: z.string(),
  longDate: z.string(),
  time: text,
  subject: text,
  reason: z.string(),
  comment: text,
  registeredByName: text,
  establishmentName: text,
  minutes: z.union([z.number(), z.string()]).nullable(),
  halfDaysCount: z.number().nullable(),
});
export const leaveRequestRecordSchema = z.object({
  id: z.number().int().positive().safe(),
  status: z.string(),
  requesterComment: text,
  approverComment: text,
  createdBy: z.string(),
  approvedByTitle: z.string(),
  createdByTitle: z.string(),
  fromDate: z.string(),
  fromTime: text,
  toDate: z.string(),
  toTime: text,
  updatedDate: z.string(),
  dateRangeTitle: z.string(),
  secondaryParentStatus: z.string(),
  secondaryParentApprovalDateText: z.string(),
  secondaryApprovalText: z.string(),
});
export const attendancePageSchema = z.object({
  // List rows can carry negative provider IDs; only exact positive references
  // may resolve through absenceRecordSchema at the public detail boundary.
  items: z.array(absenceRecordSchema.extend({ id: z.number().int().safe() })),
  more: z.boolean(),
});
export const leaveRequestListSchema = z.array(leaveRequestRecordSchema);
const common = {
  notification: notificationSchema,
  childId: z.string().min(1),
  retrievedAt: z.iso.datetime(),
};
export const attendanceDetailSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("absence"), record: absenceRecordSchema }),
  z.object({ ...common, kind: z.literal("leave_request"), record: leaveRequestRecordSchema }),
]);
export type AttendanceDetail = z.infer<typeof attendanceDetailSchema>;

export function attendanceReference(notification: z.infer<typeof notificationSchema>): {
  kind: "absence" | "leave_request";
  id: number;
} {
  const tab =
    notification.type === "AbsenceRecorded"
      ? "pastAttendance"
      : notification.type === "LeaveRequestUpdated"
        ? "leaveRequests"
        : undefined;
  if (!tab || notification.appType !== "Attendance")
    throw new InfoMentorError(
      "INVALID_CONFIGURATION",
      "This notification is not a supported attendance reference.",
    );
  const match = new RegExp(`^/#/attendance/tab/${tab}/show/([1-9][0-9]*)$`).exec(notification.url);
  const id = Number(match?.[1]);
  if (!match || !Number.isSafeInteger(id))
    throw new InfoMentorError(
      "NOT_FOUND",
      "The attendance notification has no supported exact record ID.",
    );
  return { kind: tab === "pastAttendance" ? "absence" : "leave_request", id };
}
