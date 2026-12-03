import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { attachmentResultSchema } from "../src/attachments.js";
test("attachment registration exposes typed read-only tool through fresh stdio", async () => {
  const client = new Client({ name: "attachment-test", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("test/fixtures/attachment-stdio.ts")],
        env: { PATH: process.env.PATH ?? "" },
        stderr: "pipe",
      }),
    );
    const { tools } = await client.listTools();
    expect(tools.length).toBe(11);
    const attachmentTool = tools.find((tool) => tool.name === "infomentor_read_news_attachment");
    expect(attachmentTool?.annotations?.readOnlyHint).toBe(true);
    expect(attachmentTool?.outputSchema).toBeDefined();
    const result = await client.callTool({
      name: "infomentor_read_news_attachment",
      arguments: { childId: "child-a", newsId: 7, attachmentId: "11" },
    });
    expect(result.isError).not.toBe(true);
    expect(attachmentResultSchema.parse(result.structuredContent).text).toBe(
      "Synthetic school text",
    );
    const missing = await client.callTool({
      name: "infomentor_read_news_attachment",
      arguments: { childId: "child-a", newsId: 8, attachmentId: "11" },
    });
    expect(missing.isError).toBe(true);
  } finally {
    await client.close();
  }
});
