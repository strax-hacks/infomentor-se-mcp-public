import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { CookieJar } from "tough-cookie";
import { InfoMentorClient } from "../src/client.js";
import { captureSession, writeSession } from "../src/session.js";

const input = { childId: "child-1", date: "2025-01-24", comment: "Barnet går hem med en vän." };
const row = {
  timeRegistrationId: 7001001,
  date: "2025-01-24T00:00:00",
  startDateTime: "2025-01-24T08:00:00",
  endDateTime: "2025-01-24T17:00:00",
  onLeave: false,
  isLocked: false,
  isSchoolClosed: false,
  canEdit: true,
  hasUnreadComments: false,
  hasComments: false,
  canEditComment: false,
};

type Mode =
  | "success"
  | "save-401"
  | "verification-401"
  | "preflight-then-save-401"
  | "preflight-renewal-fails"
  | "locked"
  | "not-editable"
  | "save-denied"
  | "save-network"
  | "save-malformed"
  | "mismatch"
  | "preflight-success";
async function fixture(
  mode: Mode = "success",
  parentCommentId: number | null = null,
  failPersistence = false,
) {
  const dir = await mkdtemp(join(tmpdir(), "infomentor-comment-write-"));
  const sessionFile = join(dir, "session.json");
  const credentialsFile = join(dir, "credentials.json");
  await writeFile(
    credentialsFile,
    JSON.stringify({ username: "synthetic", password: "synthetic" }),
    { mode: 0o600 },
  );
  const saved = captureSession(new CookieJar());
  saved.accountId = "parent";
  saved.selectedChildId = input.childId;
  await writeSession(saved, sessionFile);
  const state = {
    writes: 0,
    logins: 0,
    comment: null as string | null,
    payload: undefined as unknown,
    contentType: null as string | null,
  };
  const client = new InfoMentorClient({
    sessionFile,
    credentialsFile,
    writeSession: async (session, file, signal) => {
      if (failPersistence && state.writes > 0) throw new Error("must-not-leak-disk-path");
      await writeSession(session, file, signal);
    },
    fetch: async (target, init) => {
      const url = new URL(String(target));
      if (url.hostname === "infomentor.se") {
        if (init?.method === "POST") {
          state.logins++;
          return new Response("ok");
        }
        return new Response(
          '<form method="post"><input type="hidden" name="__VIEWSTATE" value="test"><input type="hidden" name="__EVENTVALIDATION" value="test"></form>',
        );
      }
      if (url.pathname.includes("isauthenticated"))
        return new Response(mode === "preflight-renewal-fails" ? "false" : "true");
      if (url.pathname === "/") {
        const parent = {
          account: {
            currentUser: { id: "parent" },
            pupils: [{ id: input.childId, name: "Synthetic child", selected: true }],
          },
          apps: [{ codeName: "timeregistration" }],
        };
        return new Response(
          `<script>IMHome.home.homeData = ${JSON.stringify(parent)}; IMHome.home.init(1);</script>`,
        );
      }
      if (
        url.pathname.endsWith("/GetTimeRegistrations/") &&
        mode.startsWith("preflight-") &&
        state.logins === 0
      )
        return new Response("synthetic expiry", { status: 401 });
      if (url.pathname.endsWith("/GetTimeRegistrations/"))
        return Response.json({ startDate: row.date, endDate: row.date, days: [row] });
      if (
        url.pathname.endsWith("/GetComments/") &&
        mode === "verification-401" &&
        state.writes > 0 &&
        state.logins === 0
      )
        return new Response("synthetic expiry", { status: 401 });
      if (url.pathname.endsWith("/GetComments/"))
        return Response.json({
          date: row.date,
          teacherComment: null,
          teacherName: null,
          teacherCommentDate: "",
          userComment: state.comment,
          userName: null,
          userCommentDate: "",
          checkedIn: "",
          checkedOut: "",
          canEdit: mode !== "not-editable",
          timesLockedBySchool: mode === "locked",
          parentCommentId,
          checkInUserDisplayName: "",
          checkOutUserDisplayName: "",
          canEditComment: false,
        });
      if (
        url.pathname.endsWith("/SaveComment/") ||
        url.pathname.endsWith("/SaveTimeRegistrations/")
      ) {
        state.writes++;
        if (mode === "save-401" && state.logins === 0)
          return new Response("synthetic rejection", {
            status: 401,
            headers: failPersistence ? { "Set-Cookie": "synthetic=rotated; Path=/; Secure" } : {},
          });
        if (mode === "preflight-then-save-401")
          return new Response("synthetic rejection", {
            status: 401,
            headers: failPersistence ? { "Set-Cookie": "synthetic=rotated; Path=/; Secure" } : {},
          });
        if (mode === "save-network") throw new Error("must-not-leak-provider-body");
        if (mode === "save-malformed") return new Response("must-not-leak-provider-body");
        if (mode === "save-denied") return Response.json({ success: false, notifications: [] });
        state.contentType = new Headers(init?.headers).get("content-type");
        const text = String(init?.body);
        if (state.contentType === "application/json") {
          state.payload = JSON.parse(text);
          state.comment =
            mode === "mismatch"
              ? "Externally changed comment"
              : (state.payload as { commentText: string }).commentText;
        } else {
          state.payload = Object.fromEntries(new URLSearchParams(text));
          state.comment = new URLSearchParams(text).get("commentText");
        }
        return Response.json(
          { success: true, notifications: [] },
          { headers: failPersistence ? { "Set-Cookie": "synthetic=rotated; Path=/; Secure" } : {} },
        );
      }
      return new Response("unexpected", { status: 404 });
    },
  });
  return {
    client,
    state,
    cleanup: async () => {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

for (const mode of [
  "save-401",
  "verification-401",
  "preflight-then-save-401",
  "success",
  "preflight-success",
] as const) {
  test(`session persistence failure cannot mask comment outcome: ${mode}`, async () => {
    const { client, state, cleanup } = await fixture(mode, null, true);
    try {
      await assert.rejects(client.setFritidsschemaComment(input), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.doesNotMatch(error.message, /must-not-leak-disk-path/);
        if (mode === "success" || mode === "preflight-success") {
          assert.match(error.message, /session persistence failed/);
          assert.match(error.message, /Read the exact record before retrying;/);
        } else {
          assert.match(error.message, /failed \(LOGIN_REQUIRED\)/);
          assert.match(error.message, mode === "verification-401" ? /verification/ : /save/);
        }
        assert.match(error.message, /before retrying/);
        return true;
      });
      assert.equal(state.writes, 1);
      assert.equal(state.logins, mode.startsWith("preflight-") ? 1 : 0);
    } finally {
      await cleanup();
    }
  });
}

for (const mode of ["save-401", "verification-401"] as const) {
  test(`comment ${mode} keeps original phase and never renews or replays a submitted write`, async () => {
    const { client, state, cleanup } = await fixture(mode);
    try {
      await assert.rejects(client.setFritidsschemaComment(input), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, new RegExp(mode === "save-401" ? "save" : "verification"));
        assert.match(error.message, /LOGIN_REQUIRED/);
        assert.match(error.message, /No automatic retry/);
        return true;
      });
      assert.equal(state.writes, 1);
      assert.equal(state.logins, 0);
      if (mode === "verification-401") assert.equal(state.comment, input.comment);
    } finally {
      await cleanup();
    }
  });
}

test("write failures after successful preflight renewal still retain their phase", async () => {
  const { client, state, cleanup } = await fixture("preflight-then-save-401");
  try {
    await assert.rejects(
      client.setFritidsschemaComment(input),
      /comment save failed \(LOGIN_REQUIRED\).*No automatic retry/,
    );
    assert.equal(state.writes, 1);
    assert.equal(state.logins, 1);
  } finally {
    await cleanup();
  }
});

test("failed preflight renewal preserves the initiating phase without submitting a write", async () => {
  const { client, state, cleanup } = await fixture("preflight-renewal-fails");
  try {
    await assert.rejects(
      client.setFritidsschemaComment(input),
      /comment preflight failed \(LOGIN_REQUIRED\); authentication refresh also failed \(LOGIN_REQUIRED\)/,
    );
    assert.equal(state.writes, 0);
    assert.equal(state.logins, 1);
  } finally {
    await cleanup();
  }
});

test("time saves also never renew or replay a submitted write", async () => {
  const { client, state, cleanup } = await fixture("save-401");
  try {
    await assert.rejects(
      client.setFritidsschemaTimes({
        childId: input.childId,
        date: input.date,
        startTime: "09:00",
        endTime: "16:00",
      }),
      /times save failed \(LOGIN_REQUIRED\).*No automatic retry/,
    );
    assert.equal(state.writes, 1);
    assert.equal(state.logins, 0);
  } finally {
    await cleanup();
  }
});

test("preflight authentication renewal may proceed once before the only save", async () => {
  const { client, state, cleanup } = await fixture("preflight-success");
  try {
    assert.equal((await client.setFritidsschemaComment(input)).verified, true);
    assert.equal(state.logins, 1);
    assert.equal(state.writes, 1);
  } finally {
    await cleanup();
  }
});

for (const mode of [
  "locked",
  "not-editable",
  "save-denied",
  "save-network",
  "save-malformed",
  "mismatch",
] as const) {
  test(`comment ${mode} fails closed without renewal or a repeated save`, async () => {
    const { client, state, cleanup } = await fixture(mode);
    try {
      await assert.rejects(client.setFritidsschemaComment(input), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.doesNotMatch(error.message, /must-not-leak-provider-body/);
        if (mode === "mismatch") assert.match(error.message, /verification failed/);
        return true;
      });
      assert.equal(state.writes, mode === "locked" || mode === "not-editable" ? 0 : 1);
      assert.equal(state.logins, 0);
      if (mode === "mismatch") assert.equal(state.comment, "Externally changed comment");
    } finally {
      await cleanup();
    }
  });
}

for (const parentCommentId of [null, 8001001]) {
  test(`comment save uses portal JSON contract and verifies persisted text (parent ID ${parentCommentId})`, async () => {
    const { client, state, cleanup } = await fixture("success", parentCommentId);
    try {
      const result = await client.setFritidsschemaComment(input);
      assert.equal(state.contentType, "application/json");
      assert.deepEqual(state.payload, {
        commentId: parentCommentId ?? 0,
        commentText: input.comment,
        timeRegistrationId: row.timeRegistrationId,
      });
      assert.equal(result.verified, true);
      assert.equal(state.comment, input.comment);
      assert.equal(state.writes, 1);
      assert.equal(state.logins, 0);
    } finally {
      await cleanup();
    }
  });
}
