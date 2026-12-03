import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { CookieJar } from "tough-cookie";
import { InfoMentorClient } from "../src/client.js";
import { captureSession, writeSession } from "../src/session.js";

const row = {
  id: 70001,
  title: "Synthetic homework",
  text: "<p>Read pages 12–15.</p><p>Answer questions 1–3.</p>",
  subjects: [{ id: 12, title: "English" }],
  startDateFull: "2026-12-09T09:00:00",
  endDateFull: "2026-12-09T10:00:00",
  startDate: "2026-12-09",
  endDate: "2026-12-09",
  startTime: "09:00",
  endTime: "10:00",
  hasAttachments: true,
};

type Fault =
  | "none"
  | "feed"
  | "drift"
  | "account"
  | "roster"
  | "restoration"
  | "selection"
  | "cancelled";
type State = {
  selected: string;
  requests: number;
  notificationReads: number;
  calendarReads: Array<{ childId: string; range: unknown }>;
  entries: unknown[];
  controller: AbortController;
};

async function fixture(
  run: (client: InfoMentorClient, state: State) => Promise<void>,
  entries: unknown[] = [row],
  fault: Fault = "none",
) {
  const directory = await mkdtemp(join(tmpdir(), "infomentor-week-snapshot-"));
  const sessionFile = join(directory, "session.json");
  const saved = captureSession(new CookieJar());
  saved.accountId = "parent";
  saved.selectedChildId = "child-2";
  await writeSession(saved, sessionFile);
  const state: State = {
    selected: "child-2",
    requests: 0,
    notificationReads: 0,
    calendarReads: [],
    entries,
    controller: new AbortController(),
  };
  const parentHtml = () => {
    const pupils = ["child-1", "child-2", "child-3"]
      .filter((id) => !(fault === "roster" && state.calendarReads.length && id === "child-3"))
      .map((id, index) => ({
        id,
        name: `Synthetic ${index}`,
        selected: state.selected === id,
        switchPupilUrl: `/Account/PupilSwitcher/SwitchPupil/${index + 101}`,
      }));
    const accountId =
      fault === "account" && state.calendarReads.length ? "other-account" : "parent";
    return `<script>IMHome.home.homeData = ${JSON.stringify({ account: { currentUser: { id: accountId }, pupils }, apps: [] })}; IMHome.home.init(IMHome.home.homeData);</script>`;
  };
  const client = new InfoMentorClient({
    sessionFile,
    fetch: async (input, init) => {
      state.requests++;
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (url.pathname === "/") return new Response(parentHtml());
      if (url.pathname.includes("SwitchPupil")) {
        if (fault === "restoration" && url.pathname.endsWith("102"))
          return new Response("Synthetic restoration failure", { status: 500 });
        state.selected = `child-${Number(url.pathname.split("/").at(-1)) - 100}`;
        if (fault === "selection" && url.pathname.endsWith("101"))
          return new Response("Synthetic failure after selection changed", { status: 500 });
        return new Response(null, {
          status: 302,
          headers: { Location: "https://hub.infomentor.se/" },
        });
      }
      if (url.pathname.includes("NotificationApp")) {
        state.notificationReads++;
        return new Response("Notification access is unavailable", { status: 403 });
      }
      if (url.pathname === "/calendarv2/calendarv2/getentries") {
        assert.equal(init?.method, "POST");
        state.calendarReads.push({
          childId: state.selected,
          range: JSON.parse(String(init?.body)),
        });
        if (fault === "drift") state.selected = "child-3";
        if (fault === "cancelled") state.controller.abort();
        if (fault === "feed") return Response.json({ malformed: true });
        return Response.json(state.entries);
      }
      return new Response("Unexpected request", { status: 404 });
    },
  });
  try {
    await run(client, state);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test("direct weekly snapshot reads the requested child without notifications and restores selection", async () => {
  await fixture(async (client, state) => {
    const result = await client.readCalendarWeek({ childId: "child-1", date: "2026-12-09" });
    assert.equal(result.kind, "calendar_week");
    assert.equal(result.childId, "child-1");
    assert.equal(result.startDate, "2026-12-07");
    assert.equal(result.endDate, "2026-12-13");
    assert.equal("notification" in result, false);
    assert.equal(result.events.length, 1);
    const event = result.events[0]!;
    assert.equal("notification" in event, false);
    assert.equal(event.eventId, row.id);
    assert.equal(event.childId, "child-1");
    assert.equal(event.title, row.title);
    assert.match(event.text, /Read pages 12–15\./);
    assert.match(event.text, /Answer questions 1–3\./);
    assert.deepEqual(event.subjects, row.subjects);
    assert.equal(event.hasAttachments, true);
    assert.equal(event.startTime, "09:00");
    assert.equal(result.skipped, 0);
    assert.deepEqual(state.calendarReads, [
      { childId: "child-1", range: { startDate: "2026-12-07", endDate: "2026-12-13" } },
    ]);
    assert.equal(state.notificationReads, 0);
    assert.equal(state.selected, "child-2");
  });
});

test("direct weekly snapshots re-fetch unchanged weeks and observe edits without notifications", async () => {
  await fixture(async (client, state) => {
    const request = { childId: "child-1", date: "2026-12-07" };
    const first = await client.readCalendarWeek(request);
    const second = await client.readCalendarWeek(request);
    assert.equal(first.events[0]?.title, row.title);
    assert.equal(second.events[0]?.title, row.title);
    assert.equal(state.calendarReads.length, 2);

    state.entries = [{ ...row, title: "Updated homework", text: "Read pages 12–20." }];
    const edited = await client.readCalendarWeek(request);
    assert.equal(edited.events[0]?.title, "Updated homework");
    assert.equal(edited.events[0]?.text, "Read pages 12–20.");
    assert.equal(state.calendarReads.length, 3);
    assert.equal(state.notificationReads, 0);
    assert.equal(state.selected, "child-2");
  });
});

test("direct weekly snapshot retains safe rich-text references and plain instructions", async () => {
  await fixture(
    async (client) => {
      const result = await client.readCalendarWeek({ childId: "child-1", date: "2026-12-07" });
      const event = result.events[0]!;
      assert.match(event.text, /Complete the worksheet/);
      assert.equal(event.description, "Bring the completed worksheet on Friday.");
      assert.deepEqual(event.links, [
        { text: "worksheet", href: "https://hub.infomentor.se/study/worksheet" },
      ]);
      assert.deepEqual(event.images, [
        { text: "Map of Sweden", href: "https://hub.infomentor.se/images/map.png" },
      ]);
      assert.equal("notification" in event, false);
    },
    [
      {
        ...row,
        text: '<p>Complete the <a href="/study/worksheet">worksheet</a>.</p><img src="/images/map.png" alt="Map of Sweden"><a href="javascript:alert(1)">Unsupported link</a><img src="javascript:alert(1)" alt="Unsupported image">',
        description: "Bring the completed worksheet on Friday.",
      },
    ],
  );
});

test("direct weekly snapshot accepts a complete empty week", async () => {
  await fixture(async (client, state) => {
    const result = await client.readCalendarWeek({ childId: "child-1", date: "2026-12-07" });
    assert.deepEqual(result.events, []);
    assert.equal(result.skipped, 0);
    assert.equal(state.selected, "child-2");
  }, []);
});

test("direct weekly snapshot reports malformed rows as incomplete without hiding valid homework", async () => {
  await fixture(
    async (client) => {
      const result = await client.readCalendarWeek({ childId: "child-1", date: "2026-12-07" });
      assert.equal(result.events.length, 1);
      assert.equal(result.events[0]?.eventId, row.id);
      assert.equal(result.skipped, 1);
    },
    [row, { id: "malformed" }],
  );
});

test("direct weekly snapshot keeps original dates for multi-day events overlapping the week", async () => {
  const overlapping = {
    ...row,
    isAllDayEvent: true,
    startDate: "2026-12-06",
    endDate: "2026-12-14",
    startDateFull: "2026-12-06T00:00:00",
    endDateFull: "2026-12-14T00:00:00",
  };
  await fixture(
    async (client) => {
      const result = await client.readCalendarWeek({ childId: "child-1", date: "2026-12-07" });
      assert.equal(result.events[0]?.startDate, overlapping.startDate);
      assert.equal(result.events[0]?.endDate, overlapping.endDate);
      assert.equal(result.events[0]?.startDateFull, overlapping.startDateFull);
      assert.equal(result.events[0]?.endDateFull, overlapping.endDateFull);
      assert.equal(result.events[0]?.isAllDayEvent, true);
    },
    [overlapping],
  );
});

test("direct weekly snapshot resolves Monday-Sunday weeks across calendar year boundaries", async () => {
  for (const [date, startDate, endDate] of [
    ["2027-01-01", "2026-12-28", "2027-01-03"],
    ["2027-01-03", "2026-12-28", "2027-01-03"],
    ["2027-01-04", "2027-01-04", "2027-01-10"],
    ["2024-12-31", "2024-12-30", "2025-01-05"],
  ] as const) {
    await fixture(async (client, state) => {
      const result = await client.readCalendarWeek({ childId: "child-1", date });
      assert.equal(result.startDate, startDate);
      assert.equal(result.endDate, endDate);
      assert.deepEqual(state.calendarReads[0]?.range, { startDate, endDate });
    }, []);
  }
});

test("direct weekly snapshot rejects invalid dates before making requests", async () => {
  await fixture(async (client, state) => {
    for (const date of [
      "2026-02-29",
      "2026-13-01",
      "2026-12-32",
      "2026-1-2",
      "2026-12-07T00:00:00Z",
    ])
      await assert.rejects(async () => client.readCalendarWeek({ childId: "child-1", date }));
    assert.equal(state.requests, 0);
    assert.equal(state.selected, "child-2");
  });
});

test("direct weekly snapshot rejects unregistered children without reading another child's calendar", async () => {
  await fixture(async (client, state) => {
    await assert.rejects(async () =>
      client.readCalendarWeek({ childId: "not-registered", date: "2026-12-07" }),
    );
    assert.equal(state.calendarReads.length, 0);
    assert.equal(state.selected, "child-2");
  });
});

test("direct weekly snapshot restores selection after calendar feed failure", async () => {
  await fixture(
    async (client, state) => {
      await assert.rejects(client.readCalendarWeek({ childId: "child-1", date: "2026-12-07" }), {
        code: "UNEXPECTED_PAGE",
      });
      assert.equal(state.selected, "child-2");
    },
    [row],
    "feed",
  );
});

test("direct weekly snapshot rejects child drift and restores the original child", async () => {
  await fixture(
    async (client, state) => {
      await assert.rejects(client.readCalendarWeek({ childId: "child-1", date: "2026-12-07" }), {
        code: "INVALID_SESSION",
      });
      assert.equal(state.selected, "child-2");
    },
    [row],
    "drift",
  );
});

test("direct weekly snapshot restores drift even when its requested child was already selected", async () => {
  await fixture(
    async (client, state) => {
      await assert.rejects(client.readCalendarWeek({ childId: "child-2", date: "2026-12-07" }), {
        code: "INVALID_SESSION",
      });
      assert.equal(state.calendarReads[0]?.childId, "child-2");
      assert.equal(state.selected, "child-2");
    },
    [row],
    "drift",
  );
});

test("direct weekly snapshot fails closed when the account or child roster changes", async () => {
  for (const fault of ["account", "roster"] as const)
    await fixture(
      async (client) => {
        await assert.rejects(client.readCalendarWeek({ childId: "child-1", date: "2026-12-07" }), {
          code: "INVALID_SESSION",
        });
      },
      [row],
      fault,
    );
});

test("direct weekly snapshot cannot report success when selection restoration fails", async () => {
  await fixture(
    async (client) => {
      await assert.rejects(client.readCalendarWeek({ childId: "child-1", date: "2026-12-07" }));
    },
    [row],
    "restoration",
  );
});

test("direct weekly snapshot restores selection after a partially successful child switch", async () => {
  await fixture(
    async (client, state) => {
      await assert.rejects(client.readCalendarWeek({ childId: "child-1", date: "2026-12-07" }));
      assert.equal(state.calendarReads.length, 0);
      assert.equal(state.selected, "child-2");
    },
    [row],
    "selection",
  );
});

test("direct weekly snapshot restores selection even when the caller cancels during the feed read", async () => {
  await fixture(
    async (client, state) => {
      await assert.rejects(
        client.readCalendarWeek(
          { childId: "child-1", date: "2026-12-07" },
          state.controller.signal,
        ),
        { code: "CANCELLED" },
      );
      assert.equal(state.calendarReads.length, 1);
      assert.equal(state.selected, "child-2");
    },
    [row],
    "cancelled",
  );
});
