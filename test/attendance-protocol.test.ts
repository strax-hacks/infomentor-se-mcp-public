import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { attendanceDetailSchema } from "../src/index.js";

test("fresh stdio attendance fixture exposes and invokes the typed public tool", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-attendance-stdio-"));
  const client = new Client({ name: "attendance-fixture", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("test/fixtures/attendance-stdio.ts")],
        env: {
          PATH: process.env.PATH ?? "",
          HOME: directory,
          INFOMENTOR_SE_SESSION_PATH: join(directory, "session.json"),
        },
        stderr: "pipe",
      }),
    );
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "infomentor_get_attendance_detail");
    assert.equal(tool?.annotations?.readOnlyHint, true);
    assert.ok(tool?.inputSchema);
    assert.ok(tool?.outputSchema);
    const result = await client.callTool({
      name: "infomentor_get_attendance_detail",
      arguments: { notificationId: 11 },
    });
    assert.ok(!result.isError);
    const detail = attendanceDetailSchema.parse(result.structuredContent);
    assert.equal(detail.kind, "absence");
    assert.equal(detail.record.id, 42);
    if (detail.kind === "absence") assert.equal(detail.record.comment, "Complete fixture detail");
    const missing = await client.callTool({
      name: "infomentor_get_attendance_detail",
      arguments: { notificationId: 99 },
    });
    assert.equal(missing.isError, true);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("combined setup and advanced stdio surface keeps every tool tier explicit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-combined-"));
  const client = new Client({ name: "combined-surface", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: resolve("bin/infomentor-se-mcp"),
        args: ["serve", "--allow-advanced-tools", "--allow-setup-tools"],
        env: {
          PATH: process.env.PATH ?? "",
          HOME: directory,
          INFOMENTOR_SE_BUN: process.execPath,
          INFOMENTOR_SE_SESSION_PATH: join(directory, "session.json"),
        },
        stderr: "pipe",
      }),
    );
    const { tools } = await client.listTools();
    assert.equal(tools.length, 22);
    assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
    for (const name of [
      "infomentor_get_attendance_detail",
      "infomentor_login",
      "infomentor_collect_updates",
      "infomentor_read_calendar_week",
    ])
      assert.ok(tools.some((t) => t.name === name));
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});
