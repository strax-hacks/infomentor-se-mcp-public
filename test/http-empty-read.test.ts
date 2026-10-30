import assert from "node:assert/strict";
import { test } from "bun:test";
import { z } from "zod";
import { InfoMentorHttp } from "../src/http.js";

for (const json of [false, true]) {
  test(`empty ${json ? "JSON" : "form"} authenticated read verifies expiry`, async () => {
    const calls: string[] = [];
    const http = new InfoMentorHttp(undefined, 0, async (input) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      return new Response(path.includes("isauthenticated") ? "false" : "");
    });
    const read = json ? http.readJsonAppData.bind(http) : http.readAppData.bind(http);
    await assert.rejects(read("NotificationApp/NotificationApp/appData", {}, z.object({})), {
      code: "LOGIN_REQUIRED",
    });
    assert.deepEqual(calls, [
      "/NotificationApp/NotificationApp/appData",
      "/authentication/authentication/isauthenticated/",
    ]);
  });
}

for (const [body, auth, path, checks] of [
  ["", "true", "NotificationApp/NotificationApp/appData", 1],
  ["not json", "false", "NotificationApp/NotificationApp/appData", 0],
  ["", "false", "Tasks/Tasks/GetAllTasks", 0],
  ["", "false", "Conference/Conference/GetCurrentConference", 0],
] as const) {
  test(`format error preserved: ${path} body=${JSON.stringify(body)} auth=${auth}`, async () => {
    let authChecks = 0;
    const http = new InfoMentorHttp(undefined, 0, async (input) => {
      if (String(input).includes("isauthenticated")) {
        authChecks++;
        return new Response(auth);
      }
      return new Response(body);
    });
    await assert.rejects(http.readJsonAppData(path, {}, z.object({})), { code: "UNEXPECTED_PAGE" });
    assert.equal(authChecks, checks);
  });
}

test("empty school write never checks auth or becomes retryable", async () => {
  let calls = 0;
  const http = new InfoMentorHttp(undefined, 0, async () => {
    calls++;
    return new Response("");
  });
  await assert.rejects(
    http.writeAppData("NotificationApp/NotificationApp/appData", {}, z.object({})),
    { code: "UNEXPECTED_PAGE" },
  );
  assert.equal(calls, 1);
});
