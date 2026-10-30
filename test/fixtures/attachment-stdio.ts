import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { CookieJar } from "tough-cookie";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { captureSession, writeSession } from "../../src/session.js";
import { createServer } from "../../src/server.js";
const dir = await mkdtemp(join(tmpdir(), "im-production-attachment-"));
const sessionFile = join(dir, "session.json");
const saved = captureSession(new CookieJar());
saved.accountId = "synthetic-parent";
saved.selectedChildId = "child-b";
await writeSession(saved, sessionFile);
let selected = "child-b";
const server = createServer({
  sessionFile,
  fetch: async (input) => {
    const url = new URL(String(input));
    if (url.pathname.includes("SwitchPupil")) {
      selected = url.pathname.endsWith("/1") ? "child-a" : "child-b";
      return new Response(null, {
        status: 302,
        headers: { location: "https://hub.infomentor.se/" },
      });
    }
    if (url.pathname === "/")
      return new Response(
        `<script>IMHome.home.homeData = ${JSON.stringify({ account: { currentUser: { id: "synthetic-parent" }, pupils: ["child-a", "child-b"].map((id, i) => ({ id, name: id, selected: id === selected, switchPupilUrl: `/Account/PupilSwitcher/SwitchPupil/${i + 1}` })) }, apps: [] })}; IMHome.home.init(IMHome.home.homeData);</script>`,
      );
    if (url.pathname === "/Communication/News/GetNewsList" && selected === "child-a")
      return Response.json({
        items: [
          {
            id: 7,
            title: "Synthetic",
            content: "",
            attachments: [
              {
                title: "a.txt",
                url: "/Resources/Resource/Download/11?api=IM2&ModuleType=NewsItem&ConnectionId=7",
              },
            ],
          },
        ],
      });
    if (url.pathname === "/Resources/Resource/Download/11" && selected === "child-a")
      return new Response("Synthetic school text");
    return new Response(null, { status: 404 });
  },
});
process.on("exit", () => {
  void rm(dir, { recursive: true, force: true });
});
await server.connect(new StdioServerTransport());
