import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { CookieJar } from "tough-cookie";
import { InfoMentorClient } from "../src/client.js";
import { captureSession, writeSession } from "../src/session.js";

for (const type of ["AbsenceRecorded", "LeaveRequestUpdated"] as const) {
  for (const failure of [
    "none",
    "missing",
    "malformed",
    "drift",
    "pagination",
    "string-minutes",
    "negative-sentinels",
    "negative-only",
  ] as const) {
    if (
      type === "LeaveRequestUpdated" &&
      ["string-minutes", "negative-sentinels", "negative-only"].includes(failure)
    )
      continue;
    test(`${type} exact detail read restores child (missing=${failure})`, async () => {
      const directory = await mkdtemp(join(tmpdir(), "infomentor-attendance-"));
      const sessionFile = join(directory, "session.json");
      const saved = captureSession(new CookieJar());
      saved.accountId = "parent";
      await writeSession(saved, sessionFile);
      let selected = "child-2";
      let reads = 0;
      const client = new InfoMentorClient({
        sessionFile,
        fetch: async (input, init) => {
          const path = new URL(input instanceof Request ? input.url : input.toString()).pathname;
          if (path.startsWith("/Account/PupilSwitcher/SwitchPupil/")) {
            selected = path.endsWith("101") ? "child-1" : "child-2";
            return new Response(null, {
              status: 302,
              headers: { Location: "https://hub.infomentor.se/" },
            });
          }
          if (path === "/")
            return new Response(
              `<script>IMHome.home.homeData = ${JSON.stringify({ account: { currentUser: { id: "parent" }, pupils: [1, 2].map((n) => ({ id: `child-${n}`, name: `Child ${n}`, selected: selected === `child-${n}`, switchPupilUrl: `/Account/PupilSwitcher/SwitchPupil/${100 + n}` })) }, apps: [] })}; IMHome.home.init();</script>`,
            );
          if (path.includes("NotificationApp"))
            return Response.json({
              notifications: [
                {
                  id: 11,
                  title: "Notice",
                  subTitle: "",
                  subjectsCourses: "",
                  dateSent: "2026-01-01",
                  appType: "Attendance",
                  state: "New",
                  type,
                  url: `/#/attendance/tab/${type === "AbsenceRecorded" ? "pastAttendance" : "leaveRequests"}/show/42`,
                  pupilIM2Id: 1,
                  pupilSourceId: "2372|child-1|TEST",
                  currentlySelectedPupil: false,
                },
              ],
            });
          assert.equal(selected, "child-1");
          assert.equal(init?.method, "POST");
          reads++;
          const row =
            type === "AbsenceRecorded"
              ? {
                  id: 42,
                  shortDate: "1 Jan",
                  longDate: "1 January",
                  time: null,
                  subject: null,
                  reason: "Absent",
                  comment: "Detail",
                  registeredByName: null,
                  establishmentName: null,
                  minutes: failure === "string-minutes" ? "45" : null,
                  halfDaysCount: null,
                }
              : {
                  id: 42,
                  status: "Approved",
                  requesterComment: "Request detail",
                  approverComment: "Approved detail",
                  createdBy: "Guardian",
                  approvedByTitle: "School",
                  createdByTitle: "Guardian",
                  fromDate: "2026-01-01",
                  fromTime: "",
                  toDate: "2026-01-02",
                  toTime: "",
                  updatedDate: "2025-12-01",
                  dateRangeTitle: "January",
                  secondaryParentStatus: "Pending",
                  secondaryParentApprovalDateText: "",
                  secondaryApprovalText: "",
                };
          if (type === "AbsenceRecorded") {
            assert.equal(path, "/Attendance/Attendance/GetAttendanceList");
            assert.deepEqual(JSON.parse(String(init?.body)), { page: reads, pageSize: 100 });
            if (failure === "drift") selected = "child-2";
            if (failure === "malformed") return Response.json({ items: [{ id: 42 }], more: false });
            if (failure === "negative-sentinels" || failure === "negative-only")
              return Response.json({
                items: [
                  { ...row, id: -1, minutes: null },
                  ...(failure === "negative-only" ? [] : [row]),
                ],
                more: false,
              });
            if (failure === "pagination" && reads === 1)
              return Response.json({ items: [{ ...row, id: 41 }], more: true });
            return Response.json({ items: failure === "missing" ? [] : [row], more: false });
          }
          assert.equal(path, "/Attendance/Attendance/GetLeaveRequestList");
          assert.deepEqual(JSON.parse(String(init?.body)), {});
          if (failure === "drift") selected = "child-2";
          if (failure === "malformed") return Response.json([{ id: 42 }]);
          return Response.json(failure === "missing" ? [] : [row]);
        },
      });
      try {
        if (["missing", "malformed", "drift", "negative-only"].includes(failure))
          await assert.rejects(client.getAttendanceDetail({ notificationId: 11 }), {
            code:
              failure === "missing" || failure === "negative-only"
                ? "NOT_FOUND"
                : failure === "drift"
                  ? "INVALID_SESSION"
                  : "UNEXPECTED_PAGE",
          });
        else {
          const result = await client.getAttendanceDetail({ notificationId: 11 });
          assert.equal(result.record.id, 42);
          assert.equal(result.childId, "child-1");
          assert.equal(result.notification.id, 11);
          if (result.kind === "absence" && failure === "string-minutes")
            assert.equal(result.record.minutes, "45");
        }
        assert.equal(selected, "child-2");
        assert.equal(reads, failure === "pagination" && type === "AbsenceRecorded" ? 2 : 1);
      } finally {
        await client.close();
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
}
