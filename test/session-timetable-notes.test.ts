import assert from "node:assert/strict";
import { test } from "bun:test";
import { timetableEntrySchema, timetableResponseSchema } from "../src/session.js";

const entry = {
  start: "2026-10-19",
  end: "2026-10-19",
  title: "Synthetic lesson",
  startTime: "08:00",
  endTime: "09:00",
  allDay: false,
  establishmentName: null,
  notes: { roomInfo: "Room A", timetableNotes: "Bring a book", tutors: "Teacher" },
};

test("timetable normalizes only nullish presentation note fields", () => {
  for (const field of ["roomInfo", "timetableNotes", "tutors"] as const) {
    for (const value of [null, undefined, ""]) {
      const notes = { ...entry.notes, [field]: value };
      if (value === undefined) delete notes[field];
      const parsed = timetableEntrySchema.parse({ ...entry, notes });
      assert.deepEqual(parsed.notes, { ...entry.notes, [field]: "" });
    }
    assert.equal(
      timetableEntrySchema.safeParse({ ...entry, notes: { ...entry.notes, [field]: 42 } }).success,
      false,
    );
  }
});

test("timetable still requires the notes object and essential date/time strings", () => {
  const { notes: _notes, ...withoutNotes } = entry;
  for (const invalid of [withoutNotes, { ...entry, notes: null }]) {
    assert.equal(timetableEntrySchema.safeParse(invalid).success, false);
    assert.deepEqual(timetableResponseSchema.parse({ items: [invalid] }), {
      items: [],
      skipped: 1,
    });
  }
  for (const field of ["start", "end", "startTime", "endTime"] as const) {
    for (const value of [null, undefined, 42]) {
      assert.equal(timetableEntrySchema.safeParse({ ...entry, [field]: value }).success, false);
    }
  }
});
