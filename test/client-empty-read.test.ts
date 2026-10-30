import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { CookieJar } from "tough-cookie";
import { InfoMentorClient } from "../src/client.js";
import { captureSession, writeSession } from "../src/session.js";

for (const mode of [
  "recovered",
  "still-empty",
  "repeated-expiry",
  "auth-valid",
  "wrong-account",
] as const) {
  test(`empty read recovery is bounded and same-account: ${mode}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "infomentor-empty-"));
    const sessionFile = join(dir, "session.json");
    const credentialsFile = join(dir, "credentials.json");
    await writeFile(
      credentialsFile,
      JSON.stringify({ username: "synthetic-user", password: "synthetic-password" }),
      { mode: 0o600 },
    );
    const saved = captureSession(new CookieJar());
    saved.accountId = "parent";
    saved.selectedChildId = "child-1";
    await writeSession(saved, sessionFile);
    let logins = 0;
    let reads = 0;
    const client = new InfoMentorClient({
      sessionFile,
      credentialsFile,
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.includes("isauthenticated"))
          return new Response(
            mode === "auth-valid" || (logins > 0 && (mode !== "repeated-expiry" || reads < 2))
              ? "true"
              : "false",
          );
        if (url.hostname === "infomentor.se") {
          if (init?.method === "POST") {
            logins++;
            return new Response("ok");
          }
          return new Response(
            '<form method="post"><input type="hidden" name="__VIEWSTATE" value="test"><input type="hidden" name="__EVENTVALIDATION" value="test"></form>',
          );
        }
        if (url.pathname === "/") {
          const parent = {
            account: {
              currentUser: { id: mode === "wrong-account" && logins ? "other" : "parent" },
              pupils: [{ id: "child-1", name: "Child A", selected: true }],
            },
            apps: [],
          };
          return new Response(
            `<script>IMHome.home.homeData = ${JSON.stringify(parent)}; IMHome.home.init(1);</script>`,
          );
        }
        if (url.pathname === "/NotificationApp/NotificationApp/appData") {
          reads++;
          return new Response(mode === "recovered" && logins ? '{"notifications":[]}' : "");
        }
        return new Response("unexpected", { status: 404 });
      },
    });
    try {
      if (mode === "recovered")
        assert.deepEqual((await client.getNotifications()).notifications, []);
      else
        await assert.rejects(client.getNotifications(), {
          code:
            mode === "auth-valid" || mode === "still-empty" ? "UNEXPECTED_PAGE" : "LOGIN_REQUIRED",
        });
      assert.equal(logins, mode === "auth-valid" ? 0 : 1);
      assert.equal(reads, mode === "auth-valid" || mode === "wrong-account" ? 1 : 2);
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
