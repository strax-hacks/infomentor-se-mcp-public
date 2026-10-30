import assert from "node:assert/strict";
import { test } from "bun:test";
import { isCalendarNotification, calendarEventIdFromNotificationUrl } from "../src/calendar.js";

test("calendar routing requires metadata and a validated provider route", () => {
  for (const type of ["CalendarV2", "CalendarV2EventCreated", "CalendarV2UpcomingEvent"]) {
    assert.equal(
      isCalendarNotification({
        type,
        appType: "Calendar",
        url: "/#/calendarv2/whole_week?eventId=42",
      }),
      true,
    );
    assert.equal(
      isCalendarNotification({
        type,
        appType: "CalendarV2",
        url: "https://example.invalid/?eventId=42",
      }),
      false,
    );
  }
  assert.equal(
    isCalendarNotification({
      type: "CalendarV2FutureReminder",
      appType: "CalendarV2",
      url: "/#/calendarv2/whole_week?eventId=42",
    }),
    true,
  );
  assert.equal(
    isCalendarNotification({
      type: "AbsenceRecorded",
      appType: "Absence",
      url: "/#/calendarv2/whole_week?eventId=42",
    }),
    false,
  );
});

test("ambiguous and non-calendar event links never provide an exact event ID", () => {
  for (const url of [
    "/#/calendarv2/whole_week?eventId=42&eventId=43",
    "https://example.invalid/?eventId=42",
    "/#/calendarv2/whole_week?eventId=0",
  ]) {
    assert.equal(calendarEventIdFromNotificationUrl(url), undefined);
  }
});
