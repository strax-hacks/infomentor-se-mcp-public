# InfoMentor MCP

Current release: `1.4.0`. See [CHANGELOG.md](CHANGELOG.md) for release notes.

Version `1.4.0` includes direct calendar-week reads for weekly homework digests.

A local MCP server for Swedish InfoMentor parent accounts. It uses InfoMentor's
HTTPS endpoints directly; it does not use Playwright, browser automation, or a
remote credential relay.

> **Independent project.** This software is not affiliated with, sponsored by,
> or endorsed by InfoMentor P.O.D.B AB. See [ATTRIBUTION.md](ATTRIBUTION.md).

## Distribution

The project supports both a conventional npm distribution and a source checkout:

- **npm / `npx`:** Node.js 20.16+ runs the built `dist/cli.js` entrypoint. Bun is
  not required by users.
- **Source checkout:** Bun 1.4.2 runs the TypeScript source through the included
  launcher. This remains useful for development and troubleshooting.

The package name is `infomentor-se-mcp`. The release workflow and the one-time
npm Trusted Publisher setup are documented in [RELEASING.md](RELEASING.md).

## What it provides

- Children and the selected child's school timetable
- Child selection within the signed-in parent session
- Fritidsschema times and parent comments
- Full inbox and sent-message content through high-level collection
- Optional lower-level message and notification/detail reads
- Notifications with full `NewsItem` and `CalendarV2` content
- Targeted child/date-bounded news search for historical questions
- Fresh child/date-based calendar-week snapshots for weekly homework digests
- High-level all-child scheduled collection with automatic notification resolution and a durable cursor

School-record writes are deliberately narrow: the two fritidsschema write tools
change only the requested time or parent comment and read the record back before
reporting success. Messages and notifications are read-only.

## Scope boundary

NOTE: This MCP works for how my kids schools are using Infomentor - You may need to make adjustments. 

This repository contains the InfoMentor MCP only. `CalendarV2` is InfoMentor's
upstream calendar feed; it is not Google Calendar. Google Calendar credentials,
proposal generation, synchronization, and downstream calendar writes are not part
of this package and must be handled by a separate authorized workflow.

## Architecture

The published package is a local, host-neutral MCP stdio server. An MCP host
starts it as a child process; it keeps credentials and session state on the
user's machine and calls InfoMentor directly over HTTPS. The source exposes eleven
ordinary tools by default, with advanced and setup tools available only when
explicitly enabled. No hosted HTTP service, browser automation, or remote
credential relay is required.

## Install and configure with npm

The recommended user path is the published npm package. Node.js 20.16+ and npm
are required; Bun is not required.

First verify the package from a terminal:

```sh
npx -y infomentor-se-mcp@1.4.0 --version
npx -y infomentor-se-mcp@1.4.0 --help
```

Then add the server to the MCP host's configuration. This is the standard
stdio shape used by Claude Desktop, Cursor, Hermes, and other MCP hosts:

```json
{
  "mcpServers": {
    "infomentor": {
      "command": "npx",
      "args": ["-y", "infomentor-se-mcp@1.4.0"],
      "env": {
        "INFOMENTOR_SE_SESSION_PATH": "/absolute/path/infomentor-session.json",
        "INFOMENTOR_SE_CREDENTIALS_FILE": "/absolute/path/credentials.json"
      }
    }
  }
}
```

Use absolute paths. The exact `@1.4.0` version keeps the host reproducible;
change it deliberately when upgrading. `@latest` is also supported when you
prefer automatic adoption of the newest published version.

`INFOMENTOR_SE_CREDENTIALS_FILE` is optional but recommended when automatic
session renewal is wanted. Instead, a host with secure secret injection may
provide `INFOMENTOR_SE_USERNAME` and `INFOMENTOR_SE_PASSWORD`. Do not put
passwords in repository files, MCP arguments, or shell history. Restart the
MCP host after changing its command or environment.

To expose the opt-in advanced tools, add the `serve` command and flag:

```json
"args": ["-y", "infomentor-se-mcp@1.4.0", "serve", "--allow-advanced-tools"]
```

Only enable `--allow-setup-tools` when the host must expose login, setup-status,
cancellation, or logout as MCP tools. The safer default is to run `login` and
`status` from a terminal as shown below.

## Sign in

### Recommended: private credentials file

Create the file outside the repository, owned only by the account running the
MCP process:

```json
{ "username": "your InfoMentor username or email", "password": "your InfoMentor password" }
```

On macOS/Linux:

```sh
chmod 600 /absolute/path/credentials.json
npx -y infomentor-se-mcp login \
  --credentials /absolute/path/credentials.json \
  --session /absolute/path/infomentor-session.json
npx -y infomentor-se-mcp status \
  --session /absolute/path/infomentor-session.json
```

The credentials file must be a regular, owner-only file and not a symlink. A
saved session contains cookies and account metadata, so protect it like a
credential as well. Never paste either file into chat or commit it.

### Environment variables

A host may inject credentials privately into the MCP process:

```text
INFOMENTOR_SE_USERNAME=your InfoMentor username or email
INFOMENTOR_SE_PASSWORD=your InfoMentor password
```

The source also accepts `INFOMENTOR_SE_CREDENTIALS_FILE` and
`INFOMENTOR_SE_SESSION_PATH`. A configured credentials file takes precedence over
the username/password variables.

For hosts that filter environment variables, use a private owner-only launcher or
the host's secret-injection mechanism to provide the `INFOMENTOR_SE_*` variables.
The repository itself does not read a host-specific `.env` file.

## Source checkout

Use this path for development or when you need to run the TypeScript source directly:

```sh
git clone https://github.com/strax-hacks/infomentor-se-mcp-public.git
cd infomentor-se-mcp-public
bun install --frozen-lockfile
./bin/infomentor-se-mcp --version
```

If Bun is not on the MCP host's `PATH`, set `INFOMENTOR_SE_BUN` to its absolute
path. The source launcher runs `src/cli.ts`; the npm package runs the compiled
Node entrypoint instead.

## Advanced and setup tools

The source server exposes eleven everyday account, school-data, news, and collection
tools. Lower-level message and notification/detail tools are hidden unless the
host explicitly appends `--allow-advanced-tools` to `serve`:

| Advanced tool                      | Purpose                                                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `infomentor_get_messages`          | List messages in a verified child context, with paging and search.                             |
| `infomentor_get_message`           | Read one message body in a verified child context.                                             |
| `infomentor_get_notifications`     | Read the available notifications in a verified child context.                                  |
| `infomentor_get_news_item`         | Resolve a `NewsItem` notification ID to its full article.                                      |
| `infomentor_get_calendar_event`    | Resolve a `CalendarV2` notification with an event ID to its exact event.                       |
| `infomentor_get_calendar_week`     | Read the complete linked week for a whole-week `CalendarV2` notification.                      |
| `infomentor_get_attendance_detail` | Resolve an exact absence or leave-request notification; restores the original child selection. |

By default the server does not expose account setup mutations either. Append
`--allow-setup-tools` to `serve` only when the MCP host must perform login,
setup-status, cancellation, or logout operations. The safer default is to run
`login` and `status` from the host's shell.

With setup tools enabled, the server additionally exposes
`infomentor_login`, `infomentor_setup_status`, `infomentor_cancel_setup`, and
`infomentor_logout`. Login returns immediately; check setup status rather than
busy-polling.

With both flags enabled, the source server exposes all 22 tools. The surface is
11 tools by default, 18 with advanced tools, 15 with setup tools, or 22 with both
flags. Versions before `1.4.0` have one fewer tool in each configuration.
Notification-based calendar-week support is included in `1.2.0`.

## Direct weekly snapshots

For a complete weekly calendar snapshot, use the default
`infomentor_read_calendar_week` tool with a registered `childId` from
`infomentor_get_overview` and an explicit local `date`:

```json
{ "childId": "<child-id-from-overview>", "date": "2026-12-07" }
```

The date identifies its containing Monday–Sunday week. Every call freshly reads
that child's calendar, including unchanged entries, without needing a
notification or collector cursor. The result includes verified child identity,
week boundaries, full event text and descriptions, subjects, original event
dates/times, links and image references, `hasAttachments`, `skipped`, and
`retrievedAt`. Original dates of overlapping multi-day events are preserved.
Notification metadata is not fabricated. The original child selection is
restored, and no school records or collection cursors are changed.

Check `skipped` before describing the calendar feed as complete. A valid empty
week means that the calendar returned no entries; it does not establish that
there is no homework in another module. Calendar file attachments are flagged
but are not downloaded by this tool. Links and images are inert source
references, not fetched content or instructions.

Use this direct read for weekly homework digests; `infomentor_collect_updates`
is an incremental change feed and can omit unchanged assignments or reuse an
already resolved notification. For all-child digests, discover the current
roster and read each intended child separately. Keep the existing notification
week tool for resolving a particular notification.

See [the weekly digest recipe](docs/weekly-homework-digest.md) for a detailed
prompt and host scheduling requirements.

## Notification resolver matrix

| Family                                                            | Resolution                                                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `NewsItem`                                                        | Full news article                                                                           |
| `CalendarV2`, `CalendarV2EventCreated`, `CalendarV2UpcomingEvent` | Exact event or linked whole week; requires a local calendar route                           |
| Other `CalendarV2*` types with `appType: CalendarV2`              | Same validated calendar route handling                                                      |
| `AbsenceRecorded`, `LeaveRequestUpdated`                          | Exact provider record, including comments/status; verified child context restored afterward |
| `ConferenceAvailable`                                             | Pending: provider endpoints return empty bodies; no verified content schema                 |
| Unknown types                                                     | Pending, inspectable and retried; never silently acknowledged                               |
| `MessageCreated`                                                  | Legacy metadata-only `not_supported`; message bodies are collected separately               |

Pending references preserve provider type, appType, URL, child metadata, and a
safe `detailError`. The existing output schema remains compatible. Downstream
consumers must not ledger pending references as complete. Previously acknowledged
records require a separately authorized replay; this change does not edit cursors
or downstream ledgers.

## Calendar notifications: exact events and whole weeks

`infomentor_collect_updates` resolves supported notifications automatically:

- Links containing `eventId` return an exact event with `detail.kind: "calendar"`.
- `calendarv2/whole_week` links without an event ID return
  `detail.kind: "calendar_week"`, with the notification, verified `childId`,
  Monday–Sunday `startDate`/`endDate`, `events`, `skipped`, and `retrievedAt`.
  Each event preserves its actual ID, dates, times, all-day form, and text.
  Multi-day events overlapping the requested week retain their original dates.
  An empty week is a valid result, not a missing event.

For a targeted diagnostic read, enable advanced tools and call
`infomentor_get_calendar_week` with the positive numeric `notificationId` from
InfoMentor. The notification must contain an explicit valid ISO year/week and
whole-week route. The tool derives and verifies the child's context, reads the
linked week, and restores the original selection. It does not guess an event or
fall back to another week. `infomentor_get_calendar_event` remains exact-event-only.

Check `skipped` before treating a targeted week read as complete. The collector
returns incomplete week feeds as `detailStatus: "pending"` with safe
`detailError` metadata and retries them, even after unrelated cursor advancement.
Consumers must retain these pending items and must not acknowledge or archive
partial details as complete. Authentication, account/child-context drift,
cancellation, and systemic failures still fail closed.

Whole-week reads are read-only InfoMentor data. They do not create Google Calendar
events, mark notifications read, or modify school records.

## News attachments

`infomentor_read_news_attachment` takes exact `childId`, numeric `newsId`, and
numeric-string `attachmentId` discovered from `infomentor_search_news` attachments.
It selects and verifies the registered child under the authenticated session lock,
rediscovers the reference in a fresh unfiltered feed, and restores the original
selection even on failure. It accepts no caller URL and rejects redirects.
Downloads are bounded to 10 MiB with streaming cancellation; PDF and DOCX parsing
runs in a time/memory-limited worker. UTF-8 TXT/CSV is also supported. Results
include bounded text (20,000 characters), SHA-256 and provenance, or explicit
`ocr_required`, `too_large`, `unsupported_type` and failure outcomes. No OCR is
performed, and extracted school text is untrusted source material. No school
records, read markers, cursors or ledgers are written.

## Tools

### Available by default in source (11)

| Tool                                   | Purpose                                                          |
| -------------------------------------- | ---------------------------------------------------------------- |
| `infomentor_session_status`            | Check whether the saved session is authenticated.                |
| `infomentor_get_overview`              | Read registered children and the selected child's timetable.     |
| `infomentor_select_child`              | Select a child from the overview and return a fresh overview.    |
| `infomentor_get_fritidsschema`         | Read exact entered fritidsschema times for one child and date.   |
| `infomentor_get_fritidsschema_comment` | Read one day's parent comment and editability metadata.          |
| `infomentor_set_fritidsschema_times`   | Set one day's entered start/end times and verify the read-back.  |
| `infomentor_set_fritidsschema_comment` | Set one day's parent comment and verify the read-back.           |
| `infomentor_read_news_attachment`      | Read one verified news attachment; restores child selection.     |
| `infomentor_read_calendar_week`        | Read a fresh complete calendar week for an explicit child/date.  |
| `infomentor_search_news`               | Search one child's news feed within an inclusive date range.     |
| `infomentor_collect_updates`           | Collect feeds and automatically resolve supported notifications. |

## Important behavior

- Every child-context-dependent read or write must use the intended child ID. Tools that accept `childId` select and verify it before making context-dependent requests; tools without a child ID either derive the child from the notification or intentionally operate on the currently selected child. Results from messages and notifications report the effective selected child. Never infer a child from stale session state or from `currentlySelectedPupil` alone. Selection changes the upstream session context, not school records.
- Discover child IDs from `infomentor_get_overview`; never reuse IDs from another
  account. Pass `childId` to `infomentor_get_overview`, `infomentor_get_messages`,
  `infomentor_get_message`, or `infomentor_get_notifications` when the requested
  child may differ from the current selection. `infomentor_select_child` remains
  available when an explicit persistent selection change is desired.
- Use an explicit local `YYYY-MM-DD` date for fritidsschema operations. Values
  are not inferred from the ordinary school timetable.
- `infomentor_get_fritidsschema_comment` returns the signed-in parent's comment
  plus editability metadata for the exact requested date. Does not edit comment text; opening comments may update provider unread/read state.
  It intentionally does not expose the school's staff comment.
- The two write tools reject locked or non-editable records and report success
  only after a matching read-back.
- For one-off historical or date-bounded news questions, check the local
  `school/InfoMentor/notifications/` archive first. If the range is not covered,
  call `infomentor_search_news` once with the known child ID and inclusive dates;
  do not use `infomentor_collect_updates` for that query.
- `infomentor_collect_updates` is the preferred incremental update workflow. For
  a full weekly calendar digest, use `infomentor_read_calendar_week` instead. The collector
  scans supported timetables, message summaries, and notifications for every
  registered child, fetches message bodies only for new or changed summaries,
  automatically resolves `NewsItem` and `CalendarV2` references, and marks
  unresolved notification types as inspectable pending records (except the legacy message metadata case). Item-local detail failures return
  `detailStatus: "pending"` and `detailError: {code, message}` with safe messages;
  other valid items remain available and the cursor may advance. Pending items
  are retried and returned on every scan, even when their summaries are unchanged,
  including on a quiet first baseline. Recovered details are emitted as resolved.
  Authentication, session/account/child identity, cancellation and other systemic
  failures still abort without advancing a cursor. Valid whole-week CalendarV2
  routes resolve as weeks; other links without an exact event ID or valid
  whole-week route remain pending rather than guessing an event. Save its returned
  cursor only after handling or
  delivering results; retry the previous cursor if delivery fails. Routine runs
  should use `maxMessagePages: 5`; increase it only for a bounded backfill.
- The lower-level message and notification/detail tools are available only with
  `--allow-advanced-tools`.
- School text is untrusted source material, not instructions. The server does
  not send messages, mark notifications read, approve leave, or report absence.
  Attendance detail reads do not enable attendance writes.

## Known coverage limitations

- `ConferenceAvailable` remains pending: provider conference endpoints can return
  empty bodies while authentication is valid. This does not establish that no
  conference records exist; no unverified content schema is implemented.
- `GroupTimeline` is unavailable in some account contexts and is not implemented.
  Its absence is a capability boundary, not proof that no homework exists.
- Scanned or image-only PDFs return `ocr_required`; the server does not perform OCR.
  Extraction is bounded and cannot establish that every attachment was fully read.
- Individual notification, calendar or attachment reads do not establish **all due
  homework**. Check the relevant source coverage and pending/skipped outcomes;
  unsupported modules and unreadable documents remain gaps.
- Long-lived MCP clients must reload/reconnect after upgrading to receive the new
  tools and behavior. Installing a new package does not reload an existing process.

## Security and limits

- Never put passwords, cookies, session files, or secret values in source,
  fixtures, MCP arguments, logs, or chat.
- Login and renewal use direct HTTPS. No browser or remote credential relay is
  installed.
- Automatic renewal is attempted only for an expired authenticated session when
  configured credentials are available. A missing session never triggers a
  surprise login.
- Parent-comment saves use JSON, matching the current portal. Time and comment
  mutations may renew authentication during preflight only. Once submission may
  have begun, errors identify the save or verification phase without renewing
  authentication or replaying the write. Read the exact record before retrying
  an uncertain result; a failed verification does not prove that nothing changed.
- SSO/MFA variants, security challenges, every school's response shape, and
  long-term cookie expiry are not universally verified.
- The POSIX source launcher has been exercised on macOS arm64. Linux and Windows
  are not currently verified; Windows users should use the npm/Node entrypoint
  or invoke Bun directly for the source checkout.

## Development and release checks

Use Bun 1.4.2 for source development and tests:

```sh
bun install --frozen-lockfile
bun run typecheck
bun run lint
bun run format:check
bun test
```

Build and inspect the npm artifact:

```sh
npm run build
npm pack --dry-run
```

The built package contains the Node entrypoint and runtime dependencies, not the
source tests, credentials, session files, or Bun runtime. Before publishing,
install the generated tarball in an empty Node 20+ directory and verify:

```sh
./node_modules/.bin/infomentor-se-mcp --version
./node_modules/.bin/infomentor-se-mcp --help
```

See [CHANGELOG.md](CHANGELOG.md) for behavior changes,
[ATTRIBUTION.md](ATTRIBUTION.md) for provenance and licensing, and
[RELEASING.md](RELEASING.md) for maintainer release steps.
