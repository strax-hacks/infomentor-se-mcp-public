import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";

test("public barrel exports calendar and attendance contracts", async () => {
  const api = await import("../src/index.js");
  for (const name of [
    "attachmentRequestSchema",
    "attachmentResultSchema",
    "calendarEventRequestSchema",
    "calendarEventSchema",
    "calendarEventContentSchema",
    "calendarWeekReadRequestSchema",
    "calendarWeekReadSchema",
    "calendarWeekEntrySchema",
    "calendarWeekRequestSchema",
    "calendarWeekSchema",
    "attendanceDetailRequestSchema",
    "attendanceDetailSchema",
    "absenceRecordSchema",
    "leaveRequestRecordSchema",
  ]) {
    assert.ok(name in api, `Missing public export: ${name}`);
  }
});

test("the source MCP server speaks stdio, registers tools, and fails closed without a session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-mcp-source-"));
  const client = new Client({ name: "infomentor-source-smoke", version: "1.0.0" });
  let stderr = "";

  try {
    const transport = new StdioClientTransport({
      command: resolve("bin/infomentor-se-mcp"),
      args: ["serve"],
      cwd: resolve("."),
      env: {
        PATH: process.env.PATH ?? "",
        HOME: directory,
        TMPDIR: directory,
        INFOMENTOR_SE_BUN: process.execPath,
        INFOMENTOR_SE_SESSION_PATH: join(directory, "session.json"),
        INFOMENTOR_SE_CREDENTIALS_FILE: join(directory, "credentials.json"),
      },
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });

    await client.connect(transport);
    assert.equal(client.getServerVersion()?.name, "infomentor-se-mcp");
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).toSorted(), [
      "infomentor_collect_updates",
      "infomentor_get_fritidsschema",
      "infomentor_get_fritidsschema_comment",
      "infomentor_get_overview",
      "infomentor_read_calendar_week",
      "infomentor_read_news_attachment",
      "infomentor_search_news",
      "infomentor_select_child",
      "infomentor_session_status",
      "infomentor_set_fritidsschema_comment",
      "infomentor_set_fritidsschema_times",
    ]);
    assert.ok(tools.every((tool) => tool.outputSchema));
    const calendarWeek = tools.find((tool) => tool.name === "infomentor_read_calendar_week");
    assert.equal(calendarWeek?.annotations?.readOnlyHint, true);
    const calendarInput = calendarWeek?.inputSchema as {
      required?: string[];
      properties?: Record<string, unknown>;
    };
    assert.deepEqual(calendarInput.required?.toSorted(), ["childId", "date"]);
    assert.ok(!calendarInput.properties?.notificationId);
    assert.match(JSON.stringify(calendarWeek?.outputSchema), /"links"/);
    assert.doesNotMatch(JSON.stringify(calendarWeek?.outputSchema), /"notification"/);
    const commentRead = tools.find((tool) => tool.name === "infomentor_get_fritidsschema_comment");
    assert.equal(commentRead?.annotations?.readOnlyHint, false);
    assert.equal(commentRead?.annotations?.destructiveHint, false);
    assert.ok(
      commentRead?.description?.includes(
        "Does not edit comment text; opening comments may update provider unread/read state.",
      ),
    );
    const collector = tools.find((tool) => tool.name === "infomentor_collect_updates");
    const outputSchema = JSON.stringify(collector?.outputSchema);
    assert.match(outputSchema, /"pending"/);
    assert.match(outputSchema, /"detailError"/);
    assert.match(outputSchema, /"NOT_FOUND"/);
    assert.match(collector?.description ?? "", /retried and returned on every scan/);
    const overviewTool = tools.find((tool) => tool.name === "infomentor_get_overview");
    const overviewInput = overviewTool?.inputSchema as
      | { properties?: Record<string, unknown> }
      | undefined;
    assert.ok(overviewInput?.properties?.childId);
    assert.match(
      tools.find((tool) => tool.name === "infomentor_get_overview")?.description ?? "",
      /Pass childId to select and verify/,
    );
    assert.match(
      tools.find((tool) => tool.name === "infomentor_select_child")?.description ?? "",
      /Later reads are context-dependent/,
    );

    const status = await client.callTool({ name: "infomentor_session_status", arguments: {} });
    z.object({ authenticated: z.literal(false) }).parse(status.structuredContent);

    const overview = await client.callTool({ name: "infomentor_get_overview", arguments: {} });
    assert.equal(overview.isError, true);
    assert.equal(overview.structuredContent, undefined);
    const calendar = await client.callTool({
      name: "infomentor_read_calendar_week",
      arguments: { childId: "synthetic-child", date: "2026-12-07" },
    });
    assert.equal(calendar.isError, true);
    assert.equal(calendar.structuredContent, undefined);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }

  assert.equal(stderr, "");
});

test("advanced notification and message tools are opt-in", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-mcp-advanced-"));
  const client = new Client({ name: "infomentor-advanced-smoke", version: "1.0.0" });

  try {
    const transport = new StdioClientTransport({
      command: resolve("bin/infomentor-se-mcp"),
      args: ["serve", "--allow-advanced-tools"],
      cwd: resolve("."),
      env: {
        PATH: process.env.PATH ?? "",
        HOME: directory,
        TMPDIR: directory,
        INFOMENTOR_SE_BUN: process.execPath,
        INFOMENTOR_SE_SESSION_PATH: join(directory, "session.json"),
        INFOMENTOR_SE_CREDENTIALS_FILE: join(directory, "credentials.json"),
      },
      stderr: "pipe",
    });

    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).toSorted(), [
      "infomentor_collect_updates",
      "infomentor_get_attendance_detail",
      "infomentor_get_calendar_event",
      "infomentor_get_calendar_week",
      "infomentor_get_fritidsschema",
      "infomentor_get_fritidsschema_comment",
      "infomentor_get_message",
      "infomentor_get_messages",
      "infomentor_get_news_item",
      "infomentor_get_notifications",
      "infomentor_get_overview",
      "infomentor_read_calendar_week",
      "infomentor_read_news_attachment",
      "infomentor_search_news",
      "infomentor_select_child",
      "infomentor_session_status",
      "infomentor_set_fritidsschema_comment",
      "infomentor_set_fritidsschema_times",
    ]);
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const attendance = byName.get("infomentor_get_attendance_detail");
    assert.equal(attendance?.annotations?.readOnlyHint, true);
    assert.ok(attendance?.outputSchema);
    assert.match(JSON.stringify(attendance?.inputSchema), /notificationId/);
    assert.match(JSON.stringify(attendance?.outputSchema), /leave_request/);
    const denied = await client.callTool({
      name: "infomentor_get_attendance_detail",
      arguments: { notificationId: 11 },
    });
    assert.equal(denied.isError, true);
    assert.match(
      byName.get("infomentor_get_messages")?.description ?? "",
      /Pass childId to select and verify/,
    );
    assert.match(byName.get("infomentor_get_message")?.description ?? "", /Pass the same childId/);
    assert.match(
      byName.get("infomentor_get_notifications")?.description ?? "",
      /verified child context/,
    );
    for (const name of [
      "infomentor_get_messages",
      "infomentor_get_message",
      "infomentor_get_notifications",
    ]) {
      const inputSchema = byName.get(name)?.inputSchema as
        | { properties?: Record<string, unknown> }
        | undefined;
      assert.ok(inputSchema?.properties?.childId);
    }
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("setup tools remain independently opt-in", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-mcp-setup-"));
  const client = new Client({ name: "infomentor-setup-smoke", version: "1.0.0" });

  try {
    const transport = new StdioClientTransport({
      command: resolve("bin/infomentor-se-mcp"),
      args: ["serve", "--allow-setup-tools"],
      cwd: resolve("."),
      env: {
        PATH: process.env.PATH ?? "",
        HOME: directory,
        TMPDIR: directory,
        INFOMENTOR_SE_BUN: process.execPath,
        INFOMENTOR_SE_SESSION_PATH: join(directory, "session.json"),
        INFOMENTOR_SE_CREDENTIALS_FILE: join(directory, "credentials.json"),
      },
      stderr: "pipe",
    });

    await client.connect(transport);
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    assert.equal(names.length, 15);
    assert.ok(names.includes("infomentor_login"));
    assert.ok(names.includes("infomentor_logout"));
    assert.ok(!names.includes("infomentor_get_notifications"));
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});
