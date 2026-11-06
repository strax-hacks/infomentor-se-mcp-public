import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { collectUpdates, collectionSchema, type CollectionSource } from "../src/collection.js";
import { type CalendarEvent } from "../src/calendar.js";
import { type NewsItem } from "../src/news.js";
import { InfoMentorError, throwIfAborted, type Notifications } from "../src/session.js";

test("attendance collection resolves verified detail instead of leaving metadata pending", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-attendance-collection-"));
  try {
    const { source, state } = sourceFor(join(directory, "session.json"));
    state.notificationKind = "AbsenceRecorded";
    state.notificationUrl = "/#/attendance/tab/pastAttendance/show/42";
    Object.assign(source, {
      resolveAttendanceDetail: async (
        _id: number,
        _signal: AbortSignal,
        notification: Notifications["notifications"][number],
      ) => ({
        kind: "absence",
        childId: "first",
        notification,
        retrievedAt: new Date().toISOString(),
        record: {
          id: 42,
          shortDate: "Today",
          longDate: "Synthetic date",
          time: null,
          subject: null,
          reason: "Absent",
          comment: "Detail",
          registeredByName: null,
          establishmentName: null,
          minutes: null,
          halfDaysCount: null,
        },
      }),
    });
    const result = await collectUpdates({ includeExisting: true }, source);
    const updates = result.updates.filter((x) => x.kind === "notification");
    assert.ok(updates.length > 0);
    for (const update of updates)
      if (update.kind === "notification") assert.equal(update.data.detailStatus, "resolved");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const summary = (id: number, version = 0) => ({
  id,
  messageContextType: "General",
  sentUser: { id: 2, displayName: "Synthetic teacher" },
  isNew: true,
  messageSubject: "Synthetic subject",
  timeSent: id === 11 && version ? `2026-09-11T08:00:0${version}` : "2026-09-11T08:00:00",
});

function sourceFor(sessionFile: string) {
  const state = {
    selected: "first",
    account: "parent",
    body: "Private message body",
    removed: false,
    drift: false,
    restoreFails: false,
    expires: false,
    expired: false,
    abort: new AbortController(),
    cancel: false,
    duplicateNoticeId: false,
    renameDuringScan: false,
    detailReads: 0,
    messageVersion: 0,
    notificationKind: "MessageCreated" as string,
    notificationUrl: "/#/message/show/11",
    skipped: { timetable: 0, messages: 0, notifications: 0 },
  };

  const children = [
    { id: "first", name: "Synthetic first child" },
    { id: "second", name: "Synthetic second child" },
  ];

  const source: CollectionSource = {
    sessionFile,
    async getParent(signal) {
      throwIfAborted(signal);

      if (state.expired) throw new InfoMentorError("LOGIN_REQUIRED", "Sign in again.");

      return {
        account: {
          currentUser: { id: state.account },
          pupils: children.map((child) => ({ ...child, selected: child.id === state.selected })),
        },
        apps: [{ codeName: "timetable" }],
      };
    },
    async selectChild(childId, signal) {
      throwIfAborted(signal);

      if (state.restoreFails && childId === "first")
        throw new InfoMentorError("NETWORK_ERROR", "Synthetic restoration failure.");
      state.selected = childId;

      return source.getParent(signal);
    },
    async readTimetable(parent, signal) {
      throwIfAborted(signal);
      const selected = parent.account.pupils.find((child) => child.selected)?.id;
      const skipped = selected === "first" ? state.skipped.timetable : 0;

      return {
        items: skipped
          ? []
          : [
              {
                start: "2026-09-11T09:00:00",
                end: "2026-09-11T10:00:00",
                title: "Synthetic timetable",
                startTime: "09:00",
                endTime: "10:00",
                notes: { roomInfo: "", timetableNotes: "", tutors: "" },
                allDay: false,
                establishmentName: "Synthetic school",
              },
            ],
        skipped,
      };
    },
    async getMessages(folder, page, signal) {
      throwIfAborted(signal);

      if (state.expires) {
        state.expired = true;
        throw new InfoMentorError("LOGIN_REQUIRED", "Sign in again.");
      }

      const id = folder === "sent" ? 21 : page === 1 ? 11 : 12;

      const skipped =
        state.selected === "first" && folder === "inbox" && page === 1 ? state.skipped.messages : 0;

      return {
        items: state.removed && id === 12 ? [] : skipped ? [] : [summary(id, state.messageVersion)],
        more: folder === "inbox" && page === 1,
        skipped,
      };
    },
    async getMessage(id, signal) {
      throwIfAborted(signal);
      state.detailReads++;

      return {
        ...summary(id, state.messageVersion),
        messageBodyPlainText: id === 11 ? state.body : "Other private body",
        toUsers: [{ id: 3, displayName: "Synthetic guardian" }],
        messageFolder: id === 21 ? "Sent" : "Inbox",
      };
    },
    async getNotifications(signal) {
      throwIfAborted(signal);

      if (state.drift) state.selected = "second";

      if (state.cancel && state.selected === "second") state.abort.abort();

      if (state.renameDuringScan && state.selected === "second") {
        const firstChild = children[0];

        if (firstChild) firstChild.name = "Updated child name";
      }

      const notice: Notifications["notifications"][number] = {
        id: 1,
        title: "Synthetic notice",
        subTitle: "",
        subjectsCourses: "",
        dateSent: "2026-09-11",
        appType: state.notificationKind === "NewsItem" ? "News" : "Message",
        state: "Cleared",
        type: state.notificationKind,
        url:
          state.notificationKind.startsWith("CalendarV2") &&
          state.notificationUrl === "/#/message/show/11"
            ? "/#/calendarv2/whole_week?selectedYear=2026&selectedWeek=37&eventId=9003"
            : state.notificationUrl,
        pupilIM2Id: 1,
        pupilSourceId: "first",
        currentlySelectedPupil: state.selected === "first",
      };

      const notices = [notice];

      if (state.duplicateNoticeId) notices.push({ ...notice, pupilSourceId: "second" });

      const skipped = state.selected === "first" ? state.skipped.notifications : 0;

      return { notifications: skipped ? [] : notices, skipped };
    },
  };

  const enrichedSource = source as CollectionSource & {
    resolveNewsItem: (notificationId: number, signal?: AbortSignal) => Promise<NewsItem>;
    resolveCalendarEvent: (notificationId: number, signal?: AbortSignal) => Promise<CalendarEvent>;
  };
  enrichedSource.resolveNewsItem = async (notificationId, signal) => {
    throwIfAborted(signal);
    return {
      notification: {
        id: notificationId,
        title: "Synthetic news",
        subTitle: "",
        subjectsCourses: "",
        dateSent: "2026-09-11",
        appType: "News",
        state: "Cleared",
        type: "NewsItem",
        url: "/#/communication/news/9002",
        pupilIM2Id: 1,
        pupilSourceId: "1|first|SYNTHETIC",
        currentlySelectedPupil: true,
      },
      newsId: 9002,
      title: "Synthetic news",
      contentHtml: "<p>Synthetic article body</p>",
      bodyText: "Synthetic article body",
      publishedDate: "2026-09-11",
      publishedDateString: "11 Sep 2026",
      publishedBy: "Synthetic teacher",
      newsImageUrl: null,
      newsThumbnailImageUrl: null,
      links: [],
      images: [],
      attachments: [],
      skipped: 0,
      retrievedAt: "2026-09-11T08:00:00.000Z",
    } as NewsItem;
  };
  enrichedSource.resolveCalendarEvent = async (notificationId, signal) => {
    throwIfAborted(signal);
    return {
      notification: {
        id: notificationId,
        title: "Synthetic calendar event",
        subTitle: "",
        subjectsCourses: "",
        dateSent: "2026-09-11",
        appType: "Calendar",
        state: "Cleared",
        type: "CalendarV2EventCreated",
        url: "/#/calendarv2/whole_week?selectedYear=2026&selectedWeek=37&eventId=9003",
        pupilIM2Id: 1,
        pupilSourceId: "1|first|SYNTHETIC",
        currentlySelectedPupil: true,
      },
      eventId: 9003,
      childId: "first",
      title: "Synthetic homework",
      text: "Synthetic homework details",
      description: "Synthetic homework details",
      subjects: [{ id: 1, title: "Synthetic subject" }],
      courses: [],
      calendarEntryTypeId: 2,
      isAllDayEvent: true,
      startDateFull: "2026-09-11T00:00:00",
      endDateFull: "2026-09-11T23:59:59",
      startDate: "2026-09-11",
      endDate: "2026-09-11",
      formattedStartDate: "11 Sep 2026",
      formattedEndDate: "11 Sep 2026",
      startTime: null,
      endTime: null,
      hasAttachments: false,
      url: null,
      skipped: 0,
      retrievedAt: "2026-09-11T08:00:00.000Z",
    } as CalendarEvent;
  };

  return { source: enrichedSource, state };
}

test("collector resolves whole-week links to complete typed calendar-week details", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-collect-week-"));
  try {
    const { source, state } = sourceFor(join(directory, "session.json"));
    state.notificationKind = "CalendarV2EventCreated";
    state.notificationUrl = "/#/calendarv2/whole_week?selectedYear=2026&selectedWeek=37";
    // The account-wide feed repeats this child's notification while another
    // child is selected, and its presentation state can differ between reads.
    const getNotifications = source.getNotifications;
    source.getNotifications = async (signal) => {
      const feed = await getNotifications(signal);
      for (const item of feed.notifications) {
        item.pupilSourceId = "1|first|SYNTHETIC";
        item.state = state.selected === "first" ? "New" : "Cleared";
      }
      return feed;
    };
    const event = await source.resolveCalendarEvent(1);
    let reads = 0;
    source.resolveCalendarWeek = async (_id, _signal, notification) => {
      reads++;
      return {
        kind: "calendar_week",
        notification: notification!,
        childId: "first",
        startDate: "2026-09-07",
        endDate: "2026-09-13",
        events: [event],
        skipped: 0,
        retrievedAt: "2026-09-11T08:00:00.000Z",
      };
    };
    const result = await collectUpdates({ includeExisting: true }, source);
    const notice = result.updates.find((item) => item.kind === "notification");
    assert.ok(notice);
    assert.equal(notice.data.detailStatus, "resolved");
    assert.equal(notice.data.detail?.kind, "calendar_week");
    const notices = result.updates.filter((item) => item.kind === "notification");
    assert.equal(notices.length, 1);
    assert.deepEqual(notice.childIds, ["first"]);
    assert.equal(reads, 1);
    assert.equal(state.selected, "first");
    const next = await collectUpdates({ cursor: result.cursor }, source);
    assert.equal(reads, 1);
    assert.deepEqual(next.updates, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("foreign calendar-week details stay pending and retry without accepting their identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-week-identity-"));
  try {
    const { source, state } = sourceFor(join(directory, "session.json"));
    state.notificationKind = "CalendarV2EventCreated";
    state.notificationUrl = "/#/calendarv2/whole_week?selectedYear=2026&selectedWeek=37";
    let foreign = true;
    let reads = 0;
    source.resolveCalendarWeek = async (_id, _signal, notification) => {
      reads++;
      return {
        kind: "calendar_week",
        notification: notification!,
        childId: foreign ? "second" : "first",
        startDate: "2026-09-07",
        endDate: "2026-09-13",
        events: [],
        skipped: 0,
        retrievedAt: "2026-09-11T08:00:00.000Z",
      };
    };
    const baseline = await collectUpdates({}, source);
    const notice = baseline.updates.find((item) => item.kind === "notification");
    assert.ok(notice);
    assert.deepEqual(notice.childIds, ["first"]);
    assert.equal(notice.data.detailStatus, "pending");
    assert.equal(notice.data.detail, undefined);
    const retry = await collectUpdates({ cursor: baseline.cursor }, source);
    assert.equal(reads, 2);
    assert.equal(retry.cursor, baseline.cursor);
    foreign = false;
    const recovered = await collectUpdates({ cursor: retry.cursor }, source);
    assert.equal(reads, 3);
    assert.ok(
      recovered.updates.some(
        (item) => item.kind === "notification" && item.data.detailStatus === "resolved",
      ),
    );
    const next = await collectUpdates({ cursor: recovered.cursor }, source);
    assert.deepEqual(next.updates, []);
    assert.equal(reads, 3);
    assert.equal(state.selected, "first");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("incomplete calendar-week details stay pending and retry with an unchanged summary", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-week-retry-"));
  try {
    const { source, state } = sourceFor(join(directory, "session.json"));
    state.notificationKind = "CalendarV2EventCreated";
    state.notificationUrl = "/#/calendarv2/whole_week?selectedYear=2026&selectedWeek=37";
    let reads = 0;
    source.resolveCalendarWeek = async (_id, _signal, notification) => ({
      kind: "calendar_week",
      notification: notification!,
      childId: "first",
      startDate: "2026-09-07",
      endDate: "2026-09-13",
      events: [],
      skipped: ++reads <= 2 ? 1 : 0,
      retrievedAt: "2026-09-11T08:00:00.000Z",
    });
    const first = await collectUpdates({ includeExisting: true }, source);
    const notice = first.updates.find((item) => item.kind === "notification");
    assert.ok(notice);
    assert.equal(notice.data.detailStatus, "pending");
    assert.equal(notice.data.detail?.kind, "calendar_week");
    const retry = await collectUpdates({ cursor: first.cursor }, source);
    assert.equal(reads, 2);
    assert.ok(
      retry.updates.some(
        (item) => item.kind === "notification" && item.data.detailStatus === "pending",
      ),
    );
    const recovered = await collectUpdates({ cursor: retry.cursor }, source);
    assert.equal(reads, 3);
    assert.ok(
      recovered.updates.some(
        (item) => item.kind === "notification" && item.data.detailStatus === "resolved",
      ),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("item detail failure retains metadata alongside good items", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-pending-"));
  try {
    const { source, state } = sourceFor(join(directory, "session.json"));
    state.notificationKind = "CalendarV2EventCreated";
    source.resolveCalendarEvent = async () => {
      throw new InfoMentorError("UNEXPECTED_PAGE", "PRIVATE upstream text must not escape");
    };
    const result = await collectUpdates({ includeExisting: true }, source);
    collectionSchema.parse(result);
    assert.ok(result.updates.some((item) => item.kind === "message"));
    const notice = result.updates.find((item) => item.kind === "notification");
    assert.ok(notice);
    assert.equal(notice.data.detailStatus, "pending");
    assert.equal(notice.data.detail, undefined);
    assert.deepEqual(notice.data.detailError, {
      code: "UNEXPECTED_PAGE",
      message: "InfoMentor notification details are unavailable; collection will retry this item.",
    });
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE upstream/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("unchanged pending details retry after cursor advancement and emit recovered content", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-retry-"));
  try {
    const { source, state } = sourceFor(join(directory, "session.json"));
    state.notificationKind = "NewsItem";
    const resolve = source.resolveNewsItem;
    const getNotifications = source.getNotifications;
    source.getNotifications = async (signal) => {
      const feed = await getNotifications(signal);
      const first = feed.notifications[0]!;
      return { ...feed, notifications: [first, { ...first, id: 2 }] };
    };
    let reads = 0;
    let failing = true;
    source.resolveNewsItem = async (id, signal) => {
      if (id === 1) {
        reads++;
        if (failing) throw new InfoMentorError("INVALID_CONFIGURATION", "Synthetic missing ID");
      }
      return resolve(id, signal);
    };
    const baseline = await collectUpdates({ includeExisting: true }, source);
    assert.ok(
      baseline.updates.some(
        (item) => item.kind === "notification" && item.data.detailStatus === "resolved",
      ),
    );
    state.messageVersion = 1;
    const delta = await collectUpdates({ cursor: baseline.cursor }, source);
    assert.notEqual(delta.cursor, baseline.cursor);
    assert.equal(reads, 2);
    const pending = delta.updates.filter((item) => item.kind === "notification");
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.data.detailStatus, "pending");
    const retry = await collectUpdates({ cursor: delta.cursor }, source);
    assert.equal(reads, 3);
    assert.ok(
      retry.updates.some(
        (item) => item.kind === "notification" && item.data.detailStatus === "pending",
      ),
    );
    failing = false;
    const recovered = await collectUpdates({ cursor: retry.cursor }, source);
    assert.equal(reads, 4);
    const notice = recovered.updates.find((item) => item.kind === "notification");
    assert.ok(notice);
    assert.equal(notice.data.detailStatus, "resolved");
    assert.equal(notice.data.detail?.kind, "news");
    assert.equal(notice.data.detailError, undefined);
    const unchanged = await collectUpdates({ cursor: recovered.cursor }, source);
    assert.equal(reads, 4);
    assert.deepEqual(unchanged.updates, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("systemic resolver failures abort without a cursor", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-fail-closed-"));
  try {
    const failures = [
      ...(
        [
          "LOGIN_REQUIRED",
          "INVALID_SESSION",
          "CANCELLED",
          "ACCESS_DENIED",
          "CHALLENGE_REQUIRED",
          "RATE_LIMITED",
          "NETWORK_ERROR",
        ] as const
      ).map((code) => new InfoMentorError(code, "Synthetic systemic error")),
      new Error("Unknown systemic failure"),
    ];
    for (const [index, failure] of failures.entries()) {
      const sessionFile = join(directory, `session-${index}.json`);
      const { source, state } = sourceFor(sessionFile);
      state.notificationKind = "NewsItem";
      source.resolveNewsItem = async () => {
        throw failure;
      };
      await assert.rejects(collectUpdates({ includeExisting: true }, source));
      await assert.rejects(stat(sessionFile + ".collections"), { code: "ENOENT" });
    }
    for (const drift of ["account", "selection", "cancel"] as const) {
      const sessionFile = join(directory, drift + ".json");
      const { source, state } = sourceFor(sessionFile);
      state.notificationKind = "CalendarV2EventCreated";
      source.signal = state.abort.signal;
      source.resolveCalendarEvent = async () => {
        if (drift === "account") state.account = "other-parent";
        if (drift === "selection") state.selected = "second";
        if (drift === "cancel") state.abort.abort();
        throw new InfoMentorError("UNEXPECTED_PAGE", "Synthetic resolution failure");
      };
      await assert.rejects(collectUpdates({ includeExisting: true }, source));
      await assert.rejects(stat(sessionFile + ".collections"), { code: "ENOENT" });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("pending baseline surfaces every supported item-local error and absent resolver", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-item-errors-"));
  try {
    for (const [index, code] of (
      ["INVALID_CONFIGURATION", "UNEXPECTED_PAGE", "NOT_FOUND"] as const
    ).entries()) {
      const { source, state } = sourceFor(join(directory, `${index}.json`));
      state.notificationKind = "CalendarV2EventCreated";
      source.resolveCalendarEvent = async () => {
        throw new InfoMentorError(code, "Synthetic failure");
      };
      const result = await collectUpdates({}, source);
      const notice = result.updates.find((item) => item.kind === "notification");
      assert.ok(notice);
      assert.equal(notice.data.detailStatus, "pending");
      assert.equal(notice.data.detailError?.code, code);
    }
    const { source, state } = sourceFor(join(directory, "absent.json"));
    state.notificationKind = "NewsItem";
    delete (source as CollectionSource).resolveNewsItem;
    const result = await collectUpdates({}, source);
    assert.ok(
      result.updates.some(
        (item) => item.kind === "notification" && item.data.detailStatus === "pending",
      ),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

for (const notificationType of [
  "CalendarV2UpcomingEvent",
  "AbsenceRecorded",
  "LeaveRequestUpdated",
  "ConferenceAvailable",
  "FutureProviderType",
]) {
  test(`notification family ${notificationType} remains resolved or inspectable across cursors`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "infomentor-type-"));
    try {
      const { source, state } = sourceFor(join(directory, "session.json"));
      state.notificationKind = notificationType;
      state.notificationUrl =
        "/#/calendarv2/whole_week?selectedYear=2026&selectedWeek=37&eventId=9003";
      const result = await collectUpdates({}, source);
      collectionSchema.parse(result);
      const notice = result.updates.find((item) => item.kind === "notification");
      // Resolved baseline is intentionally quiet; pending references must surface.
      if (notificationType === "CalendarV2UpcomingEvent") {
        const existing = await collectUpdates({ includeExisting: true }, source);
        const resolved = existing.updates.find((item) => item.kind === "notification");
        assert.equal(resolved?.data.detailStatus, "resolved");
        assert.equal(resolved?.data.detail?.kind, "calendar");
      } else {
        assert.equal(notice?.data.detailStatus, "pending");
        assert.ok(notice?.data.detailError?.message);
        const retry = await collectUpdates({ cursor: result.cursor }, source);
        assert.ok(
          retry.updates.some(
            (item) => item.kind === "notification" && item.data.detailStatus === "pending",
          ),
        );
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

const subtest = async (_name: string, work: () => Promise<void>): Promise<void> => work();

test("collection snapshots replay deltas, preserve context, and fail without advancing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-collection-"));

  try {
    await subtest(
      "baseline, identical grouping, full body edits, replay, and missing references",
      async () => {
        const sessionFile = join(directory, "normal.json");
        const { source, state } = sourceFor(sessionFile);
        const baseline = await collectUpdates({}, source);
        collectionSchema.parse(baseline);
        assert.equal(baseline.baseline, true);
        assert.deepEqual(baseline.updates, []);
        assert.equal(state.detailReads, 6);
        assert.equal(state.selected, "first");

        const stored = await readFile(
          join(sessionFile + ".collections", baseline.cursor + ".json"),
          "utf8",
        );

        assert.doesNotMatch(
          stored,
          /Private message|Synthetic first|Synthetic timetable|Synthetic teacher/,
        );

        if (process.platform !== "win32") {
          assert.equal((await stat(sessionFile + ".collections")).mode & 0o777, 0o700);
          assert.equal(
            (await stat(join(sessionFile + ".collections", baseline.cursor + ".json"))).mode &
              0o777,
            0o600,
          );
        }

        const unchanged = await collectUpdates({ cursor: baseline.cursor }, source);
        assert.equal(unchanged.cursor, baseline.cursor);
        assert.equal(unchanged.baseline, false);
        assert.deepEqual(unchanged.updates, []);
        assert.equal(state.detailReads, 6);

        const existing = await collectUpdates({ includeExisting: true }, source);
        assert.equal(existing.updates.length, 7);
        const timetable = existing.updates.find((item) => item.kind === "timetable");
        assert.ok(timetable);
        assert.deepEqual(timetable.childIds, ["first", "second"]);
        const notification = existing.updates.find((item) => item.kind === "notification");
        assert.ok(notification);
        assert.deepEqual(notification.childIds, ["first"]);
        assert.equal(notification.data.state, "Cleared");
        assert.ok(!("currentlySelectedPupil" in notification.data));

        state.duplicateNoticeId = true;
        const duplicateId = await collectUpdates({ cursor: baseline.cursor }, source);
        assert.equal(duplicateId.updates.length, 1);
        const duplicate = duplicateId.updates[0];
        assert.ok(duplicate);
        assert.equal(duplicate.kind, "notification");
        assert.equal(duplicate.sourceId, '["second",1]');
        assert.deepEqual(duplicate.childIds, ["second"]);
        state.duplicateNoticeId = false;

        state.body = "Changed body with a changed summary";
        state.messageVersion = 1;
        const delta = await collectUpdates({ cursor: baseline.cursor }, source);
        assert.notEqual(delta.cursor, baseline.cursor);
        assert.equal(delta.updates.length, 1);
        assert.equal(delta.updates[0]?.kind, "message");
        assert.deepEqual(delta.updates[0].childIds, ["first", "second"]);
        const replay = await collectUpdates({ cursor: baseline.cursor }, source);
        assert.deepEqual(replay.updates, delta.updates);
        assert.equal(
          await readFile(join(sessionFile + ".collections", baseline.cursor + ".json"), "utf8"),
          stored,
        );
        const accepted = await collectUpdates({ cursor: delta.cursor }, source);
        assert.deepEqual(accepted.updates, []);

        state.removed = true;
        const missing = await collectUpdates({ cursor: delta.cursor }, source);
        assert.deepEqual(missing.missing, [
          { kind: "message", sourceId: "12", folder: "inbox", childIds: ["first", "second"] },
        ]);
        assert.deepEqual(missing.updates, []);
      },
    );

    await subtest("pagination limit restores selection and writes no snapshot", async () => {
      const sessionFile = join(directory, "limit.json");
      const { source, state } = sourceFor(sessionFile);
      state.selected = "second";
      await assert.rejects(collectUpdates({ maxMessagePages: 1 }, source), /maxMessagePages/);
      assert.equal(state.selected, "second");
      await assert.rejects(stat(sessionFile + ".collections"), { code: "ENOENT" });
    });

    await subtest(
      "selection interference and cancellation restore with a fresh signal",
      async () => {
        const sessionFile = join(directory, "drift.json");
        const { source, state } = sourceFor(sessionFile);
        state.drift = true;
        await assert.rejects(collectUpdates({}, source), /selected child changed/);
        assert.equal(state.selected, "first");
        state.drift = false;
        state.cancel = true;
        source.signal = state.abort.signal;
        await assert.rejects(collectUpdates({}, source), { code: "CANCELLED" });
        assert.equal(state.selected, "first");
        await assert.rejects(stat(sessionFile + ".collections"), { code: "ENOENT" });
      },
    );

    await subtest(
      "restoration failure prevents a cursor and preserves authentication errors",
      async () => {
        const sessionFile = join(directory, "restore.json");
        const { source, state } = sourceFor(sessionFile);
        state.restoreFails = true;
        await assert.rejects(collectUpdates({}, source), /restoration of the original child/);
        await assert.rejects(stat(sessionFile + ".collections"), { code: "ENOENT" });
        state.restoreFails = false;
        state.selected = "first";
        state.expires = true;
        await assert.rejects(collectUpdates({}, source), { code: "LOGIN_REQUIRED" });
        await assert.rejects(stat(sessionFile + ".collections"), { code: "ENOENT" });
      },
    );

    await subtest(
      "account mismatch and expired cursors require an explicit new baseline",
      async () => {
        const sessionFile = join(directory, "account.json");
        const { source, state } = sourceFor(sessionFile);
        const baseline = await collectUpdates({}, source);
        state.account = "different-parent";
        await assert.rejects(collectUpdates({ cursor: baseline.cursor }, source), {
          code: "INVALID_CONFIGURATION",
        });
        assert.equal((await readdir(sessionFile + ".collections")).length, 1);
        state.account = "parent";
        const old = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000);
        await utimes(join(sessionFile + ".collections", baseline.cursor + ".json"), old, old);
        await assert.rejects(collectUpdates({ cursor: baseline.cursor }, source), {
          code: "INVALID_CONFIGURATION",
        });
      },
    );

    await subtest("oversized output fails without a snapshot", async () => {
      const sessionFile = join(directory, "large.json");
      const { source, state } = sourceFor(sessionFile);
      state.body = "x".repeat(8 * 1024 * 1024);
      await assert.rejects(collectUpdates({ includeExisting: true }, source), /response size/);
      assert.equal(state.selected, "first");
      await assert.rejects(stat(sessionFile + ".collections"), { code: "ENOENT" });
    });

    await subtest(
      "roster edits abort collection but still restore the available original child",
      async () => {
        const sessionFile = join(directory, "rename.json");
        const { source, state } = sourceFor(sessionFile);
        state.renameDuringScan = true;
        await assert.rejects(collectUpdates({}, source), /selected child changed/);
        assert.equal(state.selected, "first");
        await assert.rejects(stat(sessionFile + ".collections"), { code: "ENOENT" });
      },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("high-level collection resolves supported notification details", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-collection-details-"));

  try {
    const { source, state } = sourceFor(join(directory, "news.json"));
    state.notificationKind = "NewsItem";
    state.notificationUrl = "/#/communication/news/9002";
    const news = await collectUpdates({ includeExisting: true }, source);
    collectionSchema.parse(news);
    const newsUpdate = news.updates.find((update) => update.kind === "notification");
    assert.ok(newsUpdate);
    assert.equal(newsUpdate.data.detailStatus, "resolved");
    assert.equal(newsUpdate.data.detail?.kind, "news");
    assert.equal(newsUpdate.data.detail?.bodyText, "Synthetic article body");
    assert.ok(!("retrievedAt" in (newsUpdate.data.detail ?? {})));

    state.notificationKind = "CalendarV2EventCreated";
    state.notificationUrl =
      "/#/calendarv2/whole_week?selectedYear=2026&selectedWeek=37&eventId=9003";
    const calendar = await collectUpdates({ includeExisting: true }, source);
    collectionSchema.parse(calendar);
    const calendarUpdate = calendar.updates.find((update) => update.kind === "notification");
    assert.ok(calendarUpdate);
    assert.equal(calendarUpdate.data.detailStatus, "resolved");
    assert.equal(calendarUpdate.data.detail?.kind, "calendar");
    assert.equal(calendarUpdate.data.detail?.eventId, 9003);
    assert.equal(calendarUpdate.data.detail?.text, "Synthetic homework details");
    assert.ok(!("retrievedAt" in (calendarUpdate.data.detail ?? {})));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("collection reports skipped upstream items while retaining valid feed data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-collection-skipped-"));

  try {
    const { source, state } = sourceFor(join(directory, "session.json"));
    state.skipped.timetable = 1;
    const collection = await collectUpdates({ includeExisting: true }, source);

    collectionSchema.parse(collection);
    assert.equal(collection.skipped, 1);
    assert.deepEqual(collection.skippedByFeed, {
      timetable: 1,
      messages: 0,
      notifications: 0,
    });
    assert.ok(collection.updates.some((update) => update.kind === "message"));
    assert.ok(!collection.updates.some((update) => update.kind === "timetable"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("partial feeds preserve their baselines through unchanged recovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-collection-partial-history-"));

  try {
    const sessionFile = join(directory, "session.json");
    const { source, state } = sourceFor(sessionFile);
    const baseline = await collectUpdates({}, source);

    state.skipped = { timetable: 1, messages: 1, notifications: 1 };
    const partial = await collectUpdates({ cursor: baseline.cursor }, source);

    assert.equal(partial.skipped, 3);
    assert.deepEqual(partial.skippedByFeed, {
      timetable: 1,
      messages: 1,
      notifications: 1,
    });
    assert.deepEqual(partial.missing, []);
    assert.deepEqual(partial.updates, []);
    assert.equal(partial.cursor, baseline.cursor);

    state.skipped = { timetable: 0, messages: 0, notifications: 0 };
    const recovered = await collectUpdates({ cursor: partial.cursor }, source);

    assert.equal(recovered.skipped, 0);
    assert.deepEqual(recovered.missing, []);
    assert.deepEqual(recovered.updates, []);
    assert.equal(recovered.cursor, baseline.cursor);

    const repeated = await collectUpdates({ cursor: recovered.cursor }, source);
    assert.deepEqual(repeated.missing, []);
    assert.deepEqual(repeated.updates, []);
    assert.equal(repeated.cursor, baseline.cursor);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy snapshots upgrade summary fingerprints without replaying unchanged items", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-collection-legacy-"));

  try {
    const sessionFile = join(directory, "session.json");
    const { source, state } = sourceFor(sessionFile);
    const baseline = await collectUpdates({}, source);
    const snapshotPath = join(sessionFile + ".collections", baseline.cursor + ".json");
    const legacy = JSON.parse(await readFile(snapshotPath, "utf8")) as {
      fingerprints: Array<Record<string, unknown>>;
    };

    for (const fingerprint of legacy.fingerprints) delete fingerprint.summaryHash;
    await writeFile(snapshotPath, JSON.stringify(legacy));

    const upgraded = await collectUpdates({ cursor: baseline.cursor }, source);

    assert.deepEqual(upgraded.updates, []);
    assert.equal(upgraded.cursor, baseline.cursor);
    assert.equal(state.detailReads, 12);

    const saved = JSON.parse(await readFile(snapshotPath, "utf8")) as {
      fingerprints: Array<Record<string, unknown>>;
    };
    assert.ok(saved.fingerprints.some((fingerprint) => fingerprint.summaryHash));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
