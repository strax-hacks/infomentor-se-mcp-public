import { rm } from "node:fs/promises";
import {
  attachmentRequestSchema,
  readNewsAttachment,
  type AttachmentRequest,
  type AttachmentResult,
} from "./attachments.js";
import {
  attendanceDetailRequestSchema,
  attendanceDetailSchema,
  attendanceReference,
  attendancePageSchema,
  leaveRequestListSchema,
  type AttendanceDetailRequest,
  type AttendanceDetail,
} from "./attendance.js";
import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  login,
  importSession,
  createAuthenticatedHttp,
  hasConfiguredCredentials,
  httpFromSession,
  sessionFromHttp,
} from "./login.js";
import { withSessionLock } from "./lock.js";
import {
  collectUpdates,
  collectRequestSchema,
  type CollectRequest,
  type Collection,
} from "./collection.js";
import {
  buildSaveCommentFields,
  buildSaveTimeRegistrationsPayload,
  commentsResponseSchema,
  datePart,
  fritidsschemaCommentRequestSchema,
  fritidsschemaRequestSchema,
  fritidsschemaTimesRequestSchema,
  saveCommentResponseSchema,
  saveTimeRegistrationsResponseSchema,
  timePart,
  timeRegistrationsResponseSchema,
  addLocalDate,
  type FritidsschemaCommentRequest,
  type FritidsschemaCommentReadResult,
  type FritidsschemaCommentResult,
  type FritidsschemaRequest,
  type FritidsschemaTimesRequest,
  type FritidsschemaTimesResult,
  type FritidsschemaResult,
} from "./fritidsschema.js";
import {
  buildCalendarEvent,
  buildCalendarWeekEntry,
  isCalendarNotification,
  calendarEntriesResponseSchema,
  calendarEventIdFromNotificationUrl,
  calendarEventRequestSchema,
  calendarRangeFromNotification,
  type CalendarEntriesResponse,
  type CalendarEvent,
  type CalendarEventRequest,
  calendarWeekRequestSchema,
  calendarWeekSchema,
  calendarWeekRangeFromNotification,
  calendarWeekRangeFromDate,
  calendarWeekReadRequestSchema,
  calendarWeekReadSchema,
  type CalendarWeek,
  type CalendarWeekRequest,
  type CalendarWeekRead,
  type CalendarWeekReadRequest,
} from "./calendar.js";
import {
  buildNewsContent,
  buildNewsItem,
  childIdFromPupilSourceId,
  newsIdFromNotificationUrl,
  newsItemRequestSchema,
  newsListResponseSchema,
  newsSearchRequestSchema,
  newsSearchSchema,
  type NewsItem,
  type NewsItemRequest,
  type NewsListResponse,
  type NewsSearch,
  type NewsSearchRequest,
} from "./news.js";
import type { InfoMentorHttp } from "./http.js";
import {
  InfoMentorError,
  overviewRequestSchema,
  selectChildRequestSchema,
  messagesRequestSchema,
  messageRequestSchema,
  notificationsRequestSchema,
  messagesPageResponseSchema,
  messageDetailSchema,
  notificationsResponseSchema,
  timetableResponseSchema,
  readSession,
  sessionPath,
  throwIfAborted,
  writeSession,
  type Overview,
  type OverviewRequest,
  type SelectChildRequest,
  type SessionOptions,
  type SessionStatus,
  type MessagesRequest,
  type MessageRequest,
  type NotificationsRequest,
  type Messages,
  type Message,
  type Notifications,
  type SavedSession,
} from "./session.js";

export const loginRequestSchema = z
  .object({
    importFile: z.string().refine(isAbsolute, "Use an absolute path on the MCP host.").optional(),
    credentialsFile: z
      .string()
      .refine(isAbsolute, "Use an absolute path on the MCP host.")
      .optional(),
    allowAccountChange: z.boolean().optional(),
    timeoutSeconds: z.number().int().min(1).max(3600).default(300),
  })
  .strict();

export type LoginRequest = z.input<typeof loginRequestSchema>;

export const setupStatusSchema = z.object({
  state: z.enum(["idle", "running", "succeeded", "failed", "cancelled"]),
  operation: z.enum(["login", "import"]).optional(),
  message: z.string(),
});

export type SetupStatus = z.infer<typeof setupStatusSchema>;

type Notification = Notifications["notifications"][number];

type NotificationFeed = { notifications: Notification[]; skipped: number };

type ResolverCaches = {
  newsFeeds: Map<string, Promise<NewsListResponse>>;
  calendarFeeds: Map<string, Promise<CalendarEntriesResponse>>;
};

function comparableSession(session: SavedSession): string {
  return JSON.stringify({
    accountId: session.accountId,
    selectedChildId: session.selectedChildId,
    rateLimitedUntil: session.rateLimitedUntil,
    cookies: session.cookies.map(({ lastAccessed: _lastAccessed, ...cookie }) => cookie),
  });
}

const swedishMonths = new Map([
  ["januari", 1],
  ["februari", 2],
  ["mars", 3],
  ["april", 4],
  ["maj", 5],
  ["juni", 6],
  ["juli", 7],
  ["augusti", 8],
  ["september", 9],
  ["oktober", 10],
  ["november", 11],
  ["december", 12],
]);

function newsDatePart(value: string | null): string | undefined {
  if (!value) return undefined;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(value)?.[1];
  if (iso) return iso;

  const swedish = /^(\d{1,2})\s+([A-Za-zåäöÅÄÖ]+)\s+(\d{4})$/u.exec(value.trim());
  if (!swedish) return undefined;
  const monthName = swedish[2];
  const year = swedish[3];
  const day = swedish[1];
  if (!monthName || !year || !day) return undefined;
  const month = swedishMonths.get(monthName.toLocaleLowerCase("sv-SE"));
  if (!month) return undefined;
  return `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function newsRowDate(row: NewsListResponse["items"][number]): string | undefined {
  return newsDatePart(row.publishedDate) ?? newsDatePart(row.publishedDateString);
}

type MutationContext = {
  operation: "fritidsschema comment" | "fritidsschema times";
  phase: "preflight" | "save" | "verification";
};

/** Reuses cookies and serializes account requests for one MCP connection. */
export class InfoMentorClient {
  private active: { http: InfoMentorHttp; serializedSession: string } | undefined;
  private pending: Promise<void> = Promise.resolve();
  private readonly lifetime = new AbortController();
  private closed = false;
  private loggingOut = false;
  private setup: { controller: AbortController; promise: Promise<void> } | undefined;
  private setupStatus: SetupStatus = { state: "idle", message: "No setup operation has started." };
  private readonly options: SessionOptions;
  constructor(options: SessionOptions = {}) {
    this.options = { ...options };
  }

  private read<T>(
    read: (http: InfoMentorHttp, signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
    mutation?: MutationContext,
  ): Promise<T> {
    const combined = signal
      ? AbortSignal.any([signal, this.lifetime.signal])
      : this.lifetime.signal;

    // A local queue preserves call order; the file lock also excludes other MCP processes.
    const result = this.pending.then(async () => {
      throwIfAborted(combined);
      if (this.closed)
        throw new InfoMentorError("CANCELLED", "This InfoMentor client has been closed.");
      if (this.setup || this.loggingOut)
        throw new InfoMentorError(
          "OPERATION_IN_PROGRESS",
          "Account setup is in progress. Check infomentor_setup_status before reading school data.",
        );
      const file = sessionPath(this.options.sessionFile);
      return withSessionLock(file, combined, async () => {
        let saved = await readSession(file);
        if (this.active?.serializedSession !== JSON.stringify(saved))
          this.active = {
            http: httpFromSession(saved, this.options.fetch),
            serializedSession: JSON.stringify(saved),
          };
        let http = this.active.http;
        let preserveSession = false;
        const run = async (activeHttp: InfoMentorHttp): Promise<T> => {
          try {
            const output = await read(activeHttp, combined);
            throwIfAborted(combined);
            return output;
          } catch (cause) {
            if (!mutation || mutation.phase === "preflight") throw cause;
            const original = cause instanceof InfoMentorError ? cause : undefined;
            const error = new InfoMentorError(
              original?.code ?? "UNEXPECTED_PAGE",
              `InfoMentor ${mutation.operation} ${mutation.phase} failed (${original?.code ?? "UNEXPECTED_PAGE"}). ${original?.message ?? "Unexpected operation failure."} The write may have been stored; read the exact record before retrying. No automatic retry or login was attempted after submission.`,
              original?.retryAfterMs,
            );
            error.cause = cause;
            throw error;
          }
        };
        const execute = async (): Promise<T> => {
          try {
            // A validated parent page proves authentication and is reused below.
            const parent = await http.readParent(combined);
            if (saved.accountId && parent.account.currentUser.id !== saved.accountId)
              throw new InfoMentorError(
                "INVALID_SESSION",
                "The saved session no longer matches its verified account. Sign in explicitly before continuing.",
              );
            saved = await this.saveActive(http, saved, combined);
            return await run(http);
          } catch (cause) {
            if (mutation && mutation.phase !== "preflight") throw cause;
            if (!(cause instanceof InfoMentorError) || cause.code !== "LOGIN_REQUIRED") throw cause;
            preserveSession = true;
            if (!hasConfiguredCredentials(this.options)) throw cause;
            const accountId = saved.accountId ?? http.parent?.account.currentUser.id;
            if (!accountId)
              throw new InfoMentorError(
                "LOGIN_REQUIRED",
                "This older session expired before its account could be verified. Call infomentor_login once to enable automatic authentication refresh.",
              );
            const selectedChildId = saved.selectedChildId;
            let candidate: InfoMentorHttp;
            try {
              candidate = await createAuthenticatedHttp({
                ...this.options,
                signal: combined,
                timeoutMs: 60_000,
              });
            } catch (renewalCause) {
              throwIfAborted(combined);
              const renewal = renewalCause instanceof InfoMentorError ? renewalCause : undefined;
              const error = new InfoMentorError(
                cause.code,
                `InfoMentor ${mutation ? `${mutation.operation} preflight` : "read"} failed (${cause.code}); authentication refresh also failed (${renewal?.code ?? "UNEXPECTED_PAGE"}). The original failure was not a password check. The previous session was kept.`,
                renewal?.retryAfterMs,
              );
              error.cause = cause;
              throw error;
            }
            if (candidate.parent?.account.currentUser.id !== accountId)
              throw new InfoMentorError(
                "LOGIN_REQUIRED",
                "The configured credentials belong to a different InfoMentor account. The previous session was kept. Correct the private credentials or explicitly sign in to change accounts.",
              );
            if (selectedChildId) await candidate.readParent(combined, selectedChildId);
            saved = await this.saveActive(candidate, saved, combined);
            http = candidate;
            preserveSession = false;
            // Only reads and mutation preflight may renew and run once more.
            return await run(http);
          }
        };

        let outcome: { ok: true; value: T } | { ok: false; error: unknown };
        try {
          outcome = { ok: true, value: await execute() };
        } catch (error) {
          outcome = { ok: false, error };
        }
        if (!preserveSession && !combined.aborted) {
          try {
            await this.saveActive(http, saved, combined);
          } catch (cause) {
            // Persistence must never replace a failed/possibly submitted operation.
            if (outcome.ok) {
              const error = new InfoMentorError(
                "SESSION_PERSISTENCE_FAILED",
                mutation && mutation.phase !== "preflight"
                  ? `InfoMentor ${mutation.operation} session persistence failed. The write was verified, but the refreshed session could not be saved. Read the exact record before retrying; do not repeat the write automatically.`
                  : "InfoMentor read completed, but the refreshed session could not be saved. Read the exact record before retrying.",
              );
              error.cause = cause;
              outcome = { ok: false, error };
            }
          }
        }
        if (!outcome.ok) throw outcome.error;
        return outcome.value;
      });
    });
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async saveActive(
    http: InfoMentorHttp,
    previous: SavedSession,
    signal: AbortSignal,
  ): Promise<SavedSession> {
    const current = sessionFromHttp(http);

    if (previous.accountId && current.accountId && current.accountId !== previous.accountId)
      throw new InfoMentorError(
        "INVALID_SESSION",
        "Refusing to replace the verified account during a school-data request. Sign in explicitly to change accounts.",
      );

    if (!current.accountId && previous.accountId) current.accountId = previous.accountId;

    if (!current.selectedChildId && previous.selectedChildId)
      current.selectedChildId = previous.selectedChildId;

    if (comparableSession(current) === comparableSession(previous)) {
      this.active = { http, serializedSession: JSON.stringify(previous) };

      return previous;
    }

    await (this.options.writeSession ?? writeSession)(
      current,
      sessionPath(this.options.sessionFile),
      signal,
    );
    this.active = { http, serializedSession: JSON.stringify(current) };

    return current;
  }

  getOverview(request: OverviewRequest = {}, signal?: AbortSignal): Promise<Overview> {
    const input = overviewRequestSchema.parse(request);
    return this.read(
      (http, activeSignal) => this.overview(http, activeSignal, input.childId),
      signal,
    );
  }

  selectChild(request: SelectChildRequest, signal?: AbortSignal): Promise<Overview> {
    const { childId } = selectChildRequestSchema.parse(request);

    return this.read((http, activeSignal) => this.overview(http, activeSignal, childId), signal);
  }

  getFritidsschema(
    request: FritidsschemaRequest,
    signal?: AbortSignal,
  ): Promise<FritidsschemaResult> {
    const input = fritidsschemaRequestSchema.parse(request);

    return this.read(async (http, activeSignal) => {
      const parent = await http.readParent(activeSignal, input.childId);

      if (!parent.apps.some((app) => app.codeName === "timeregistration"))
        throw new InfoMentorError(
          "INVALID_CONFIGURATION",
          "This InfoMentor account does not provide a fritidsschema.",
        );

      const registrations = await http.readAppData(
        "TimeRegistration/TimeRegistration/GetTimeRegistrations/",
        {
          date: input.date,
          showNextWeekIfNoMoreSchoolDays: "true",
        },
        timeRegistrationsResponseSchema,
        activeSignal,
      );

      const day = registrations.days.find((item) => datePart(item.date) === input.date);

      if (!day)
        throw new InfoMentorError(
          "INVALID_CONFIGURATION",
          "No fritidsschema entry was found for the requested date.",
        );

      return {
        childId: input.childId,
        date: input.date,
        timeRegistrationId: day.timeRegistrationId,
        startDateTime: day.startDateTime,
        endDateTime: day.endDateTime,
        startTime: timePart(day.startDateTime),
        endTime: timePart(day.endDateTime),
        onLeave: day.onLeave,
        isLocked: day.isLocked,
        isSchoolClosed: day.isSchoolClosed,
        canEdit: day.canEdit,
        hasUnreadComments: day.hasUnreadComments,
        hasComments: day.hasComments,
        canEditComment: day.canEditComment,
        skipped: registrations.skipped,
        retrievedAt: new Date().toISOString(),
      };
    }, signal);
  }

  private async readFritidsschemaComments(http: InfoMentorHttp, date: string, signal: AbortSignal) {
    return http.readAppData(
      "TimeRegistration/TimeRegistration/GetComments/",
      { date },
      commentsResponseSchema,
      signal,
    );
  }

  private async readFritidsschemaCommentContext(
    http: InfoMentorHttp,
    input: Pick<FritidsschemaRequest, "childId" | "date">,
    signal: AbortSignal,
  ) {
    const parent = await http.readParent(signal, input.childId);

    if (!parent.apps.some((app) => app.codeName === "timeregistration"))
      throw new InfoMentorError(
        "INVALID_CONFIGURATION",
        "This InfoMentor account does not provide a fritidsschema.",
      );

    const registrations = await http.readAppData(
      "TimeRegistration/TimeRegistration/GetTimeRegistrations/",
      {
        date: input.date,
        showNextWeekIfNoMoreSchoolDays: "true",
      },
      timeRegistrationsResponseSchema,
      signal,
    );

    const day = registrations.days.find((item) => datePart(item.date) === input.date);

    if (!day)
      throw new InfoMentorError(
        "INVALID_CONFIGURATION",
        "No fritidsschema entry was found for the requested date.",
      );

    const comments = await this.readFritidsschemaComments(http, day.date, signal);

    return { day, comments };
  }

  getFritidsschemaComment(
    request: FritidsschemaRequest,
    signal?: AbortSignal,
  ): Promise<FritidsschemaCommentReadResult> {
    const input = fritidsschemaRequestSchema.parse(request);

    return this.read(async (http, activeSignal) => {
      const { day, comments } = await this.readFritidsschemaCommentContext(
        http,
        input,
        activeSignal,
      );

      return {
        childId: input.childId,
        date: input.date,
        timeRegistrationId: day.timeRegistrationId,
        comment: comments.userComment,
        canEditComment: comments.canEditComment,
        canEdit: comments.canEdit,
        timesLockedBySchool: comments.timesLockedBySchool,
        parentCommentId: comments.parentCommentId,
        retrievedAt: new Date().toISOString(),
      };
    }, signal);
  }

  setFritidsschemaTimes(
    request: FritidsschemaTimesRequest,
    signal?: AbortSignal,
  ): Promise<FritidsschemaTimesResult> {
    const input = fritidsschemaTimesRequestSchema.parse(request);
    const mutation: MutationContext = { operation: "fritidsschema times", phase: "preflight" };

    return this.read(
      async (http, activeSignal) => {
        const parent = await http.readParent(activeSignal, input.childId);

        if (!parent.apps.some((app) => app.codeName === "timeregistration"))
          throw new InfoMentorError(
            "INVALID_CONFIGURATION",
            "This InfoMentor account does not provide a fritidsschema.",
          );

        const registrations = await http.readAppData(
          "TimeRegistration/TimeRegistration/GetTimeRegistrations/",
          {
            date: input.date,
            showNextWeekIfNoMoreSchoolDays: "true",
          },
          timeRegistrationsResponseSchema,
          activeSignal,
        );

        const day = registrations.days.find((item) => datePart(item.date) === input.date);

        if (!day)
          throw new InfoMentorError(
            "INVALID_CONFIGURATION",
            "No fritidsschema entry was found for the requested date.",
          );

        if (!day.canEdit || day.isLocked || day.isSchoolClosed)
          throw new InfoMentorError(
            "INVALID_CONFIGURATION",
            "The fritidsschema times cannot be edited for the requested date.",
          );

        const expectedEndDate = addLocalDate(input.date, input.endTimeNextDay ? 1 : 0);
        const currentStartDate = day.startDateTime ? datePart(day.startDateTime) : undefined;
        const currentEndDate = day.endDateTime ? datePart(day.endDateTime) : undefined;

        const alreadyMatches =
          !day.onLeave &&
          currentStartDate === input.date &&
          currentEndDate === expectedEndDate &&
          timePart(day.startDateTime) === input.startTime &&
          timePart(day.endDateTime) === input.endTime;

        if (!alreadyMatches) {
          mutation.phase = "save";
          const saved = await http.writeJsonAppData(
            "TimeRegistration/TimeRegistration/SaveTimeRegistrations/",
            buildSaveTimeRegistrationsPayload(day, input),
            saveTimeRegistrationsResponseSchema,
            activeSignal,
          );

          if (!saved.success)
            throw new InfoMentorError(
              "UNEXPECTED_PAGE",
              "InfoMentor did not save the fritidsschema times.",
            );
        }

        if (!alreadyMatches) mutation.phase = "verification";
        const verifiedRegistrations = await http.readAppData(
          "TimeRegistration/TimeRegistration/GetTimeRegistrations/",
          {
            date: input.date,
            showNextWeekIfNoMoreSchoolDays: "true",
          },
          timeRegistrationsResponseSchema,
          activeSignal,
        );

        const verifiedDay = verifiedRegistrations.days.find(
          (item) => datePart(item.date) === input.date,
        );

        if (!verifiedDay)
          throw new InfoMentorError(
            "UNEXPECTED_PAGE",
            "InfoMentor reported success but the fritidsschema times could not be verified.",
          );

        const verifiedStartDateTime = verifiedDay.startDateTime;
        const verifiedEndDateTime = verifiedDay.endDateTime;

        if (
          verifiedDay.onLeave ||
          verifiedStartDateTime === null ||
          verifiedEndDateTime === null ||
          datePart(verifiedStartDateTime) !== input.date ||
          datePart(verifiedEndDateTime) !== expectedEndDate ||
          timePart(verifiedStartDateTime) !== input.startTime ||
          timePart(verifiedEndDateTime) !== input.endTime
        )
          throw new InfoMentorError(
            "UNEXPECTED_PAGE",
            "InfoMentor reported success but the fritidsschema times could not be verified.",
          );

        return {
          childId: input.childId,
          date: input.date,
          timeRegistrationId: verifiedDay.timeRegistrationId,
          startDateTime: verifiedStartDateTime,
          endDateTime: verifiedEndDateTime,
          startTime: input.startTime,
          endTime: input.endTime,
          endTimeNextDay: input.endTimeNextDay,
          changed: !alreadyMatches,
          verified: true,
        };
      },
      signal,
      mutation,
    );
  }

  setFritidsschemaComment(
    request: FritidsschemaCommentRequest,
    signal?: AbortSignal,
  ): Promise<FritidsschemaCommentResult> {
    const input = fritidsschemaCommentRequestSchema.parse(request);
    const mutation: MutationContext = { operation: "fritidsschema comment", phase: "preflight" };

    return this.read(
      async (http, activeSignal) => {
        const { day, comments } = await this.readFritidsschemaCommentContext(
          http,
          input,
          activeSignal,
        );

        if (!comments.canEdit || comments.timesLockedBySchool)
          throw new InfoMentorError(
            "INVALID_CONFIGURATION",
            "The fritidsschema comment cannot be edited for the requested date.",
          );

        mutation.phase = "save";
        const saved = await http.writeJsonAppData(
          "TimeRegistration/TimeRegistration/SaveComment/",
          buildSaveCommentFields({
            timeRegistrationId: day.timeRegistrationId,
            parentCommentId: comments.parentCommentId,
            commentText: input.comment,
          }),
          saveCommentResponseSchema,
          activeSignal,
        );

        if (!saved.success)
          throw new InfoMentorError(
            "UNEXPECTED_PAGE",
            "InfoMentor did not save the fritidsschema comment.",
          );

        // SaveComment returns a success flag, but reading the record back is the
        // authoritative confirmation that the school system stored the text.
        mutation.phase = "verification";
        const verified = await this.readFritidsschemaComments(http, day.date, activeSignal);

        if (verified.userComment !== input.comment)
          throw new InfoMentorError(
            "UNEXPECTED_PAGE",
            "InfoMentor reported success but the fritidsschema comment could not be verified.",
          );

        return {
          childId: input.childId,
          date: input.date,
          timeRegistrationId: day.timeRegistrationId,
          comment: input.comment,
          verified: true,
        };
      },
      signal,
      mutation,
    );
  }

  collectUpdates(request: CollectRequest = {}, signal?: AbortSignal): Promise<Collection> {
    const input = collectRequestSchema.parse(request);
    const deadline = AbortSignal.timeout(5 * 60_000);
    const collectionSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;

    return this.read((http, activeSignal) => {
      let cachedParent = http.parent;
      const notificationFeeds = new Map<string, NotificationFeed>();
      const resolverCaches: ResolverCaches = {
        newsFeeds: new Map(),
        calendarFeeds: new Map(),
      };

      const getParent = (nextSignal: AbortSignal) => {
        if (cachedParent) {
          const parent = cachedParent;
          cachedParent = undefined;

          return Promise.resolve(parent);
        }

        return http.readParent(nextSignal);
      };

      return collectUpdates(input, {
        sessionFile: sessionPath(this.options.sessionFile),
        signal: activeSignal,
        getParent,
        selectChild: (childId, nextSignal) => http.readParent(nextSignal, childId),
        readTimetable: async (parent, nextSignal) =>
          parent.apps.some((app) => app.codeName === "timetable")
            ? await http.readAppData(
                "timetable/timetable/appData",
                {},
                timetableResponseSchema,
                nextSignal,
              )
            : null,
        getMessages: (folder, page, nextSignal) =>
          http.readAppData(
            "Message/message/GetMessages",
            {
              page: String(page),
              pageSize: "100",
              messageText: "",
              inbox: String(folder === "inbox"),
              sentItems: String(folder === "sent"),
            },
            messagesPageResponseSchema,
            nextSignal,
          ),
        getMessage: (id, nextSignal) =>
          http.readAppData(
            "Message/message/GetMessage",
            { id: String(id) },
            messageDetailSchema,
            nextSignal,
          ),
        getNotifications: async (nextSignal) => {
          const selectedChildId =
            http.parent?.account.pupils.find((pupil) => pupil.selected)?.id ?? "";
          const cached = notificationFeeds.get(selectedChildId);
          if (cached) return cached;

          const feed = await http.readAppData(
            "NotificationApp/NotificationApp/appData",
            {},
            notificationsResponseSchema,
            nextSignal,
          );
          notificationFeeds.set(selectedChildId, feed);
          return feed;
        },
        resolveAttendanceDetail: (notificationId, nextSignal, notification) =>
          this.resolveAttendanceDetail(http, notificationId, nextSignal, notification),
        resolveNewsItem: (notificationId, nextSignal, notification) =>
          this.resolveNewsItem(http, notificationId, nextSignal, notification, resolverCaches),
        resolveCalendarEvent: (notificationId, nextSignal, notification) =>
          this.resolveCalendarEvent(http, notificationId, nextSignal, notification, resolverCaches),
        resolveCalendarWeek: (notificationId, nextSignal, notification) =>
          this.resolveCalendarWeek(http, notificationId, nextSignal, notification, resolverCaches),
      });
    }, collectionSignal);
  }

  private currentSelectedChildId(http: InfoMentorHttp): string {
    const selected = http.parent?.account.pupils.filter((pupil) => pupil.selected) ?? [];

    if (selected.length !== 1 || !selected[0])
      throw new InfoMentorError(
        "UNEXPECTED_PAGE",
        "InfoMentor did not identify exactly one selected child. Refresh infomentor_get_overview before continuing.",
      );

    return selected[0].id;
  }

  /** Selects and verifies an optional target, then returns the effective context. */
  private async ensureSelectedChild(
    http: InfoMentorHttp,
    signal: AbortSignal,
    childId?: string,
  ): Promise<string> {
    const current = this.currentSelectedChildId(http);
    if (childId === undefined || childId === current) return current;

    await http.readParent(signal, childId);
    const verified = this.currentSelectedChildId(http);

    if (verified !== childId)
      throw new InfoMentorError(
        "UNEXPECTED_PAGE",
        "InfoMentor did not confirm the requested child. Selection may have changed; refresh infomentor_get_overview before continuing.",
      );

    return verified;
  }

  private async overview(
    http: InfoMentorHttp,
    signal: AbortSignal,
    childId?: string,
  ): Promise<Overview> {
    let selectionAttempted = false;

    try {
      selectionAttempted = childId !== undefined;

      const parent =
        childId === undefined && http.parent ? http.parent : await http.readParent(signal, childId);

      const hasTimetable = parent.apps.some((app) => app.codeName === "timetable");
      let timetable: Overview["timetable"] = null;
      let skipped = 0;

      if (hasTimetable) {
        const feed = await http.readAppData(
          "timetable/timetable/appData",
          {},
          timetableResponseSchema,
          signal,
        );

        timetable = feed.items;
        skipped = feed.skipped;
      }

      const lines = parent.account.pupils.map(
        (pupil) => `${pupil.name}${pupil.selected ? " (selected)" : ""}`,
      );

      if (timetable)
        for (const item of timetable)
          lines.push(`${item.start}: ${item.title} (${item.startTime}–${item.endTime})`);
      const text = lines.join("\n");

      return {
        title: "InfoMentor parent overview",
        text: text.slice(0, 40_000),
        truncated: text.length > 40_000,
        children: parent.account.pupils.map(({ id, name, selected }) => ({ id, name, selected })),
        timetable,
        skipped,
        retrievedAt: new Date().toISOString(),
      };
    } catch (cause) {
      if (!selectionAttempted) throw cause;
      const error = cause instanceof InfoMentorError ? cause : undefined;

      throw new InfoMentorError(
        error?.code ?? "UNEXPECTED_PAGE",
        "InfoMentor could not load the selected child. Selection may have changed; refresh infomentor_get_overview before continuing.",
        error?.retryAfterMs,
      );
    }
  }

  getMessages(request: MessagesRequest = {}, signal?: AbortSignal): Promise<Messages> {
    const input = messagesRequestSchema.parse(request);

    return this.read(async (http, activeSignal) => {
      const selectedChildId = await this.ensureSelectedChild(http, activeSignal, input.childId);
      const data = await http.readAppData(
        "Message/message/GetMessages",
        {
          page: String(input.page),
          pageSize: String(input.pageSize),
          messageText: input.search,
          inbox: String(input.folder === "inbox"),
          sentItems: String(input.folder === "sent"),
        },
        messagesPageResponseSchema,
        activeSignal,
      );

      // The live endpoint reports page: 0 even when it correctly applies a requested page.
      return {
        ...data,
        page: input.page,
        pageSize: input.pageSize,
        folder: input.folder,
        selectedChildId,
        retrievedAt: new Date().toISOString(),
      };
    }, signal);
  }

  getMessage(request: MessageRequest, signal?: AbortSignal): Promise<Message> {
    const input = messageRequestSchema.parse(request);

    return this.read(async (http, activeSignal) => {
      const selectedChildId = await this.ensureSelectedChild(http, activeSignal, input.childId);

      return {
        selectedChildId,
        message: await http.readAppData(
          "Message/message/GetMessage",
          { id: String(input.id) },
          messageDetailSchema,
          activeSignal,
        ),
        retrievedAt: new Date().toISOString(),
      };
    }, signal);
  }

  readNewsAttachment(request: AttachmentRequest, signal?: AbortSignal): Promise<AttachmentResult> {
    const input = attachmentRequestSchema.parse(request);
    return this.read(async (http, activeSignal) => {
      const original = await http.readParent(activeSignal);
      const originalChild = original.account.pupils.find((pupil) => pupil.selected)?.id;
      if (!originalChild)
        throw new InfoMentorError("UNEXPECTED_PAGE", "Selected child is missing.");
      if (!original.account.pupils.some((pupil) => pupil.id === input.childId))
        throw new InfoMentorError("NOT_FOUND", "Requested child is not registered.");
      try {
        return await readNewsAttachment(
          input,
          {
            rediscover: async (childId) => {
              const parent = await http.readParent(activeSignal, childId);
              const selected = parent.account.pupils.find((pupil) => pupil.selected)?.id;
              if (
                selected !== childId ||
                parent.account.currentUser.id !== original.account.currentUser.id
              )
                throw new InfoMentorError("INVALID_SESSION", "Attachment child context mismatch.");
              const feed = await http.readJsonAppData(
                "Communication/News/GetNewsList",
                { pageSize: -1, sortBy: "lastPublishDate___SORT_DESC" },
                newsListResponseSchema,
                activeSignal,
              );
              if (feed.skipped)
                throw new InfoMentorError("UNEXPECTED_PAGE", "Attachment feed was incomplete.");
              const after = await http.readParent(activeSignal);
              if (
                after.account.currentUser.id !== original.account.currentUser.id ||
                after.account.pupils.find((pupil) => pupil.selected)?.id !== childId
              )
                throw new InfoMentorError(
                  "INVALID_SESSION",
                  "Attachment child context changed during feed read.",
                );
              return { childId: selected, items: feed.items };
            },
            download: (path, maxBytes) => http.downloadNewsAttachment(path, maxBytes, activeSignal),
          },
          activeSignal,
        );
      } finally {
        // Cleanup must still run after caller cancellation, under the same session lock.
        await http.readParent(AbortSignal.timeout(30_000), originalChild);
      }
    }, signal);
  }

  searchNews(request: NewsSearchRequest, signal?: AbortSignal): Promise<NewsSearch> {
    const input = newsSearchRequestSchema.parse(request);

    return this.read(async (http, activeSignal) => {
      const originalParent = http.parent ?? (await http.readParent(activeSignal));
      const originalChildId = originalParent.account.pupils.find((pupil) => pupil.selected)?.id;

      if (!originalChildId)
        throw new InfoMentorError(
          "UNEXPECTED_PAGE",
          "InfoMentor did not identify the currently selected child.",
        );

      const switchedChild = input.childId !== originalChildId;
      if (switchedChild) await http.readParent(activeSignal, input.childId);

      try {
        const feed = await http.readJsonAppData(
          "Communication/News/GetNewsList",
          { pageSize: -1, sortBy: "lastPublishDate___SORT_DESC" },
          newsListResponseSchema,
          activeSignal,
        );
        const rows = feed.items.filter((row) => {
          const date = newsRowDate(row);
          return date !== undefined && date >= input.fromDate && date <= input.toDate;
        });

        return newsSearchSchema.parse({
          childId: input.childId,
          fromDate: input.fromDate,
          toDate: input.toDate,
          items: rows.map((row) => buildNewsContent(row, feed.skipped)),
          skipped: feed.skipped,
          retrievedAt: new Date().toISOString(),
        });
      } finally {
        if (switchedChild) await http.readParent(activeSignal, originalChildId);
      }
    }, signal);
  }

  /** Fresh full-week snapshot, independent of notifications and incremental cursors. */
  readCalendarWeek(
    request: CalendarWeekReadRequest,
    signal?: AbortSignal,
  ): Promise<CalendarWeekRead> {
    const input = calendarWeekReadRequestSchema.parse(request);
    const range = calendarWeekRangeFromDate(input.date);
    return this.read(async (http, activeSignal) => {
      const originalParent = http.parent;
      const originalChildId = this.currentSelectedChildId(http);
      if (!originalParent)
        throw new InfoMentorError("INVALID_SESSION", "The calendar account is not verified.");
      if (!originalParent.account.pupils.some((pupil) => pupil.id === input.childId))
        throw new InfoMentorError(
          "INVALID_CONFIGURATION",
          "This child is not registered in the account. Use a child ID from infomentor_get_overview.",
        );

      const roster = (parent: NonNullable<typeof originalParent>) =>
        JSON.stringify(parent.account.pupils.map((pupil) => pupil.id).sort());
      const confirmIdentity = (parent: NonNullable<typeof originalParent>) => {
        if (
          parent.account.currentUser.id !== originalParent.account.currentUser.id ||
          roster(parent) !== roster(originalParent)
        )
          throw new InfoMentorError(
            "INVALID_SESSION",
            "InfoMentor calendar account or registered children changed during the read.",
          );
      };
      const confirmContext = (parent: NonNullable<typeof originalParent>, childId: string) => {
        confirmIdentity(parent);
        const selected = parent.account.pupils.filter((pupil) => pupil.selected);
        if (selected.length !== 1 || selected[0]?.id !== childId)
          throw new InfoMentorError(
            "INVALID_SESSION",
            "InfoMentor calendar child context changed during the read.",
          );
      };

      try {
        confirmContext(await http.readParent(activeSignal, input.childId), input.childId);
        const feed = await http.readJsonAppData(
          "calendarv2/calendarv2/getentries",
          range,
          calendarEntriesResponseSchema,
          activeSignal,
        );
        // Check without selecting; reselecting here would conceal context drift.
        confirmContext(await http.readParent(activeSignal), input.childId);
        return calendarWeekReadSchema.parse({
          kind: "calendar_week",
          childId: input.childId,
          ...range,
          events: feed.items.map((row) => buildCalendarWeekEntry(row, input.childId, feed.skipped)),
          skipped: feed.skipped,
          retrievedAt: new Date().toISOString(),
        });
      } finally {
        // Restore even after a partial selection failure or caller cancellation,
        // under the same session lock, but never switch within another account.
        const cleanupSignal = AbortSignal.timeout(30_000);
        const current = await http.readParent(cleanupSignal);
        confirmIdentity(current);
        const selected = current.account.pupils.filter((pupil) => pupil.selected);
        const restored =
          selected.length === 1 && selected[0]?.id === originalChildId
            ? current
            : await http.readParent(cleanupSignal, originalChildId);
        confirmContext(restored, originalChildId);
      }
    }, signal);
  }

  /** Resolve a CalendarV2 notification ID to its full authenticated calendar event. */
  getCalendarEvent(request: CalendarEventRequest, signal?: AbortSignal): Promise<CalendarEvent> {
    const { notificationId } = calendarEventRequestSchema.parse(request);
    return this.read(
      (http, activeSignal) => this.resolveCalendarEvent(http, notificationId, activeSignal),
      signal,
    );
  }

  /** Selection/restoration failures must never be downgraded to pending details. */
  private async readNotificationParent(
    http: InfoMentorHttp,
    signal: AbortSignal,
    childId: string,
  ): Promise<void> {
    const accountId = http.parent?.account.currentUser.id;
    try {
      const parent = await http.readParent(signal, childId);
      if (!accountId || parent.account.currentUser.id !== accountId)
        throw new InfoMentorError(
          "INVALID_SESSION",
          "The notification account changed during resolution.",
        );
    } catch (error) {
      throwIfAborted(signal);
      if (
        error instanceof InfoMentorError &&
        !["INVALID_CONFIGURATION", "UNEXPECTED_PAGE", "NOT_FOUND"].includes(error.code)
      )
        throw error;
      throw new InfoMentorError(
        "INVALID_SESSION",
        "InfoMentor could not verify the notification child context. No cursor was advanced.",
      );
    }
  }

  getCalendarWeek(request: CalendarWeekRequest, signal?: AbortSignal): Promise<CalendarWeek> {
    const { notificationId } = calendarWeekRequestSchema.parse(request);
    return this.read(
      (http, activeSignal) => this.resolveCalendarWeek(http, notificationId, activeSignal),
      signal,
    );
  }

  private async resolveCalendarWeek(
    http: InfoMentorHttp,
    notificationId: number,
    signal: AbortSignal,
    suppliedNotification?: Notification,
    resolverCaches?: ResolverCaches,
  ): Promise<CalendarWeek> {
    return calendarWeekSchema.parse(
      await this.resolveCalendarReference(
        http,
        notificationId,
        signal,
        suppliedNotification,
        resolverCaches,
        true,
      ),
    );
  }

  private async resolveCalendarEvent(
    http: InfoMentorHttp,
    notificationId: number,
    signal: AbortSignal,
    suppliedNotification?: Notification,
    resolverCaches?: ResolverCaches,
  ): Promise<CalendarEvent> {
    const result = await this.resolveCalendarReference(
      http,
      notificationId,
      signal,
      suppliedNotification,
      resolverCaches,
      false,
    );
    if ("kind" in result) throw new Error("Unexpected calendar week.");
    return result;
  }

  private async resolveCalendarReference(
    http: InfoMentorHttp,
    notificationId: number,
    signal: AbortSignal,
    suppliedNotification: Notification | undefined,
    resolverCaches: ResolverCaches | undefined,
    wholeWeek: boolean,
  ): Promise<CalendarEvent | CalendarWeek> {
    let notification = suppliedNotification;

    if (!notification) {
      const notifications = await http.readAppData(
        "NotificationApp/NotificationApp/appData",
        {},
        notificationsResponseSchema,
        signal,
      );
      notification = notifications.notifications.find((item) => item.id === notificationId);
    }

    if (!notification)
      throw new InfoMentorError(
        "INVALID_CONFIGURATION",
        "The requested InfoMentor notification is not available in the current feed.",
      );

    if (!isCalendarNotification(notification))
      throw new InfoMentorError(
        "INVALID_CONFIGURATION",
        "The requested InfoMentor notification is not a CalendarV2 event.",
      );

    const eventId = calendarEventIdFromNotificationUrl(notification.url);
    if (!wholeWeek && !eventId)
      throw new InfoMentorError(
        "NOT_FOUND",
        "This CalendarV2 notification links to a week without an event ID; an exact event cannot be safely resolved.",
      );

    const currentParent = http.parent;
    const originalChildId = currentParent?.account.pupils.find((pupil) => pupil.selected)?.id;
    const targetChildId = childIdFromPupilSourceId(notification.pupilSourceId);

    if (!originalChildId)
      throw new InfoMentorError(
        "UNEXPECTED_PAGE",
        "InfoMentor did not identify the currently selected child.",
      );

    if (!targetChildId)
      throw new InfoMentorError(
        "UNEXPECTED_PAGE",
        "InfoMentor returned a CalendarV2 notification without a supported child ID.",
      );

    const switchedChild = targetChildId !== originalChildId;
    if (switchedChild) await this.readNotificationParent(http, signal, targetChildId);

    try {
      const range = wholeWeek
        ? calendarWeekRangeFromNotification(notification.url)
        : calendarRangeFromNotification(notification.url, notification.dateSent);
      const feedKey = JSON.stringify([targetChildId, range]);
      let feedPromise = resolverCaches?.calendarFeeds.get(feedKey);
      if (!feedPromise) {
        feedPromise = http.readJsonAppData(
          "calendarv2/calendarv2/getentries",
          range,
          calendarEntriesResponseSchema,
          signal,
        );
        resolverCaches?.calendarFeeds.set(feedKey, feedPromise);
      }
      const feed = await feedPromise;
      // Never attribute a feed to a child after shared session context drift.
      // Read without selecting: selecting here would hide the changed context.
      const confirmedParent = await http.readParent(signal);
      const roster = (parent: NonNullable<typeof currentParent>) =>
        parent.account.pupils
          .map((pupil) => pupil.id)
          .sort()
          .join("|");
      if (
        !currentParent ||
        confirmedParent.account.currentUser.id !== currentParent.account.currentUser.id ||
        confirmedParent.account.pupils.find((pupil) => pupil.selected)?.id !== targetChildId ||
        roster(confirmedParent) !== roster(currentParent)
      )
        throw new InfoMentorError(
          "INVALID_SESSION",
          "InfoMentor calendar account or child context changed during the feed read.",
        );
      if (wholeWeek)
        return calendarWeekSchema.parse({
          kind: "calendar_week",
          notification,
          childId: targetChildId,
          ...range,
          events: feed.items.map((row) =>
            buildCalendarEvent(notification, row, targetChildId, feed.skipped),
          ),
          skipped: feed.skipped,
          retrievedAt: new Date().toISOString(),
        });
      const row = feed.items.find((item) => item.id === eventId);

      if (!row)
        throw new InfoMentorError(
          "UNEXPECTED_PAGE",
          "InfoMentor did not return the requested CalendarV2 event in its authenticated calendar feed.",
        );

      return buildCalendarEvent(notification, row, targetChildId, feed.skipped);
    } finally {
      if (switchedChild) await this.readNotificationParent(http, signal, originalChildId);
    }
  }

  /** Resolve a NewsItem notification ID to its full authenticated news record. */
  getNewsItem(request: NewsItemRequest, signal?: AbortSignal): Promise<NewsItem> {
    const { notificationId } = newsItemRequestSchema.parse(request);
    return this.read(
      (http, activeSignal) => this.resolveNewsItem(http, notificationId, activeSignal),
      signal,
    );
  }

  private async resolveNewsItem(
    http: InfoMentorHttp,
    notificationId: number,
    signal: AbortSignal,
    suppliedNotification?: Notification,
    resolverCaches?: ResolverCaches,
  ): Promise<NewsItem> {
    let notification = suppliedNotification;

    if (!notification) {
      const notifications = await http.readAppData(
        "NotificationApp/NotificationApp/appData",
        {},
        notificationsResponseSchema,
        signal,
      );
      notification = notifications.notifications.find((item) => item.id === notificationId);
    }

    if (!notification)
      throw new InfoMentorError(
        "INVALID_CONFIGURATION",
        "The requested InfoMentor notification is not available in the current feed.",
      );

    if (notification.type !== "NewsItem")
      throw new InfoMentorError(
        "INVALID_CONFIGURATION",
        "The requested InfoMentor notification is not a NewsItem.",
      );

    const newsId = newsIdFromNotificationUrl(notification.url);

    if (!newsId)
      throw new InfoMentorError(
        "UNEXPECTED_PAGE",
        "InfoMentor returned a NewsItem notification without a supported news ID.",
      );

    const currentParent = http.parent;
    const originalChildId = currentParent?.account.pupils.find((pupil) => pupil.selected)?.id;
    const targetChildId = childIdFromPupilSourceId(notification.pupilSourceId);

    if (!originalChildId)
      throw new InfoMentorError(
        "UNEXPECTED_PAGE",
        "InfoMentor did not identify the currently selected child.",
      );

    if (!targetChildId)
      throw new InfoMentorError(
        "UNEXPECTED_PAGE",
        "InfoMentor returned a NewsItem notification without a supported child ID.",
      );

    const switchedChild = targetChildId !== originalChildId;

    if (switchedChild) await this.readNotificationParent(http, signal, targetChildId);

    try {
      const feedKey = targetChildId;
      let feedPromise = resolverCaches?.newsFeeds.get(feedKey);
      if (!feedPromise) {
        feedPromise = http.readJsonAppData(
          "Communication/News/GetNewsList",
          { pageSize: -1, sortBy: "lastPublishDate___SORT_DESC" },
          newsListResponseSchema,
          signal,
        );
        resolverCaches?.newsFeeds.set(feedKey, feedPromise);
      }
      const feed = await feedPromise;
      const row = feed.items.find((item) => item.id === newsId);

      if (!row)
        throw new InfoMentorError(
          "UNEXPECTED_PAGE",
          "InfoMentor did not return the requested NewsItem in its authenticated news feed.",
        );

      return buildNewsItem(notification, row, feed.skipped);
    } finally {
      if (switchedChild) await this.readNotificationParent(http, signal, originalChildId);
    }
  }

  getAttendanceDetail(
    request: AttendanceDetailRequest,
    signal?: AbortSignal,
  ): Promise<AttendanceDetail> {
    const { notificationId } = attendanceDetailRequestSchema.parse(request);
    return this.read(
      (http, activeSignal) => this.resolveAttendanceDetail(http, notificationId, activeSignal),
      signal,
    );
  }

  private async resolveAttendanceDetail(
    http: InfoMentorHttp,
    notificationId: number,
    signal: AbortSignal,
    supplied?: Notification,
  ): Promise<AttendanceDetail> {
    const notification =
      supplied ??
      (
        await http.readAppData(
          "NotificationApp/NotificationApp/appData",
          {},
          notificationsResponseSchema,
          signal,
        )
      ).notifications.find((item) => item.id === notificationId);
    if (!notification)
      throw new InfoMentorError(
        "NOT_FOUND",
        "The requested notification is not in the current feed.",
      );
    const reference = attendanceReference(notification);
    const originalChildId = this.currentSelectedChildId(http);
    const targetChildId = childIdFromPupilSourceId(notification.pupilSourceId);
    if (!targetChildId)
      throw new InfoMentorError(
        "UNEXPECTED_PAGE",
        "The notification has no supported child context.",
      );
    const switched = originalChildId !== targetChildId;
    try {
      if (switched) await this.readNotificationParent(http, signal, targetChildId);
      let record;
      if (reference.kind === "leave_request") {
        const rows = await http.readJsonAppData(
          "Attendance/Attendance/GetLeaveRequestList",
          {},
          leaveRequestListSchema,
          signal,
        );
        record = rows.find((row) => row.id === reference.id);
      } else {
        // Bound the read; never resolve a different record or claim an exhausted partial list.
        for (let page = 1; page <= 20; page++) {
          const feed = await http.readJsonAppData(
            "Attendance/Attendance/GetAttendanceList",
            { page, pageSize: 100 },
            attendancePageSchema,
            signal,
          );
          record = feed.items.find((row) => row.id === reference.id);
          if (record || !feed.more) break;
        }
      }
      const accountId = http.parent?.account.currentUser.id;
      const confirmed = await http.readParent(signal);
      if (
        confirmed.account.currentUser.id !== accountId ||
        this.currentSelectedChildId(http) !== targetChildId
      )
        throw new InfoMentorError(
          "INVALID_SESSION",
          "InfoMentor attendance account or child context changed during the read.",
        );
      if (!record)
        throw new InfoMentorError(
          "NOT_FOUND",
          "The exact attendance record was not returned by InfoMentor.",
        );
      return attendanceDetailSchema.parse({
        kind: reference.kind,
        record,
        notification,
        childId: targetChildId,
        retrievedAt: new Date().toISOString(),
      });
    } finally {
      if (switched) await this.readNotificationParent(http, signal, originalChildId);
    }
  }

  getNotifications(
    request: NotificationsRequest = {},
    signal?: AbortSignal,
  ): Promise<Notifications> {
    const input = notificationsRequestSchema.parse(request);

    return this.read(async (http, activeSignal) => {
      const selectedChildId = await this.ensureSelectedChild(http, activeSignal, input.childId);
      const data = await http.readAppData(
        "NotificationApp/NotificationApp/appData",
        {},
        notificationsResponseSchema,
        activeSignal,
      );

      return {
        childId: selectedChildId,
        notifications: data.notifications.filter(
          (item) =>
            (input.includeCleared || item.state !== "Cleared") &&
            (!input.selectedChildOnly || item.currentlySelectedPupil),
        ),
        skipped: data.skipped,
        selectedChildOnly: input.selectedChildOnly,
        includeCleared: input.includeCleared,
        retrievedAt: new Date().toISOString(),
      };
    }, signal);
  }

  async getSessionStatus(signal?: AbortSignal): Promise<SessionStatus> {
    try {
      return await this.read(async () => ({ authenticated: true }), signal);
    } catch (error) {
      if (error instanceof InfoMentorError && error.code === "LOGIN_REQUIRED")
        return { authenticated: false, nextStep: error.message };
      throw error;
    }
  }

  startLogin(request: LoginRequest = {}): SetupStatus {
    const parsed = loginRequestSchema.parse(request);

    if (parsed.importFile && parsed.credentialsFile)
      throw new InfoMentorError(
        "INVALID_CONFIGURATION",
        "Choose session import or login, not both.",
      );

    if (this.closed)
      throw new InfoMentorError("CANCELLED", "This InfoMentor client has been closed.");

    if (this.setup || this.loggingOut)
      throw new InfoMentorError(
        "OPERATION_IN_PROGRESS",
        "Another setup operation is active. Check its status or cancel it first.",
      );
    const operation = parsed.importFile ? "import" : "login";
    const controller = new AbortController();
    this.setupStatus = {
      operation,
      state: "running",
      message: "Setup started. Check infomentor_setup_status for progress.",
    };

    const promise = (async () => {
      await this.pending;
      throwIfAborted(controller.signal);
      this.active = undefined;

      if (parsed.importFile)
        await importSession(
          parsed.importFile,
          { ...this.options, allowAccountChange: parsed.allowAccountChange ?? false },
          controller.signal,
        );
      else {
        const options = {
          ...this.options,
          signal: controller.signal,
          allowAccountChange: parsed.allowAccountChange ?? false,
          timeoutMs: parsed.timeoutSeconds * 1000,
        };

        await login(
          parsed.credentialsFile
            ? { ...options, credentialsFile: parsed.credentialsFile }
            : options,
        );
      }

      this.setupStatus = {
        operation,
        state: "succeeded",
        message: "Session saved. Call infomentor_session_status to verify access.",
      };
    })()
      .catch((cause: unknown) => {
        this.setupStatus = {
          operation,
          state: controller.signal.aborted ? "cancelled" : "failed",
          message: controller.signal.aborted
            ? "Setup cancelled. The previously saved session was kept."
            : cause instanceof InfoMentorError
              ? cause.message
              : "Setup failed. Check the network and session-file permissions.",
        };
      })
      .finally(() => {
        this.setup = undefined;
      });

    this.setup = { controller, promise };

    return this.getSetupStatus();
  }

  getSetupStatus(): SetupStatus {
    return { ...this.setupStatus };
  }
  async cancelSetup(): Promise<SetupStatus> {
    this.setup?.controller.abort();
    await this.setup?.promise;

    return this.getSetupStatus();
  }
  async logout(): Promise<void> {
    if (this.loggingOut)
      throw new InfoMentorError("OPERATION_IN_PROGRESS", "Logout is already in progress.");
    this.loggingOut = true;

    try {
      await this.cancelSetup();
      await this.pending;
      this.active = undefined;
      const file = sessionPath(this.options.sessionFile);
      await withSessionLock(file, undefined, async () => {
        await rm(file, { force: true });
        // Snapshots hold fingerprints and identifiers of the account; they leave with the session.
        await rm(file + ".collections", { recursive: true, force: true });
      });
      this.setupStatus = {
        state: "idle",
        message: "Local session removed. Call infomentor_login to sign in again.",
      };
    } finally {
      this.loggingOut = false;
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    this.lifetime.abort();
    await this.cancelSetup();
    await this.pending;
    this.active = undefined;
  }
}
