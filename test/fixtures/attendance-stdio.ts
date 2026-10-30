import assert from "node:assert/strict";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { CookieJar } from "tough-cookie";
import { createServer } from "../../src/server.js";
import { captureSession, writeSession } from "../../src/session.js";

await writeSession({ ...captureSession(new CookieJar()), accountId: "fixture-parent" });
const notification = {
  id: 11,
  title: "Fixture absence",
  subTitle: "",
  subjectsCourses: "",
  dateSent: "2026-01-01",
  appType: "Attendance",
  state: "New",
  type: "AbsenceRecorded",
  url: "/#/attendance/tab/pastAttendance/show/42",
  pupilIM2Id: 1,
  pupilSourceId: "fixture|child-1|TEST",
  currentlySelectedPupil: true,
};
const server = createServer({
  allowAdvancedTools: true,
  fetch: async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input.toString()).pathname;
    if (path === "/")
      return new Response(
        `<script>IMHome.home.homeData = ${JSON.stringify({ account: { currentUser: { id: "fixture-parent" }, pupils: [{ id: "child-1", name: "Fixture child", selected: true, switchPupilUrl: "/Account/PupilSwitcher/SwitchPupil/101" }] }, apps: [] })}; IMHome.home.init();</script>`,
      );
    if (path.includes("NotificationApp")) return Response.json({ notifications: [notification] });
    assert.equal(path, "/Attendance/Attendance/GetAttendanceList");
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), { page: 1, pageSize: 100 });
    return Response.json({
      items: [
        {
          id: 42,
          shortDate: "1 Jan",
          longDate: "1 January",
          time: null,
          subject: null,
          reason: "Fixture absence",
          comment: "Complete fixture detail",
          registeredByName: null,
          establishmentName: null,
          minutes: null,
          halfDaysCount: null,
        },
      ],
      more: false,
    });
  },
});
await serveStdio(() => server);
