# Changelog

## 1.4.1

- Align parent-comment saves with the current portal's JSON request body,
  including numeric comment and time-registration identifiers.
- Never renew authentication or replay time/comment mutations after submission
  may have begun, including when the save succeeds but its read-back expires.
  Report the save or verification phase and original safe error instead.
- Retain the initiating preflight/read error when authentication renewal fails.
- Preserve mutation outcomes when saving refreshed session cookies also fails;
  distinguish a verified write from a session-persistence failure without replay.
- Add complete comment-client regression coverage for creation, replacement,
  editability, failed saves, mismatched verification, and bounded safe renewal.

## 1.4.0

- Add default read-only `infomentor_read_calendar_week` for an explicit registered
  child and local date. Read the containing Monday–Sunday calendar afresh,
  independently of notifications and collection cursors, and restore the original
  child selection after verifying account, roster, and child context.
- Preserve event details, embedded links and image references, original event
  dates, and incomplete-feed counts without fabricating notification metadata.
  Calendar attachment downloads remain unsupported and are explicitly documented.
- Document a detailed weekly homework digest workflow, including fresh reads for
  unchanged assignments, source coverage, and host-owned scheduling/delivery.
- Tool surface: 11 default, 18 advanced, 15 setup, 22 combined. Scheduling and
  delivery remain the MCP host's responsibility; no schedule is activated.
- Preserve provider string-valued attendance minutes and tolerate negative
  sentinel IDs in list responses without accepting them as detail references.

## 1.3.2

- Preserve session-cookie updates from authenticated attachment downloads before
  restoring the original child selection. Add a synthetic rotated-cookie
  regression covering the download-to-restoration boundary.

## 1.3.1

- Attribute account-wide notification feed entries only to their declared pupil,
  not whichever child is selected when the feed is read. Repeated cross-child
  copies cannot create foreign-child calendar-week updates; conflicting week
  detail identities remain pending without accepting the foreign payload.

## 1.3.0

- Add default `infomentor_read_news_attachment`: exact-child fresh-feed
  rediscovery, fixed-origin authenticated nonredirecting bounded downloads,
  bounded PDF/DOCX worker extraction and UTF-8 text, hashes/provenance, and
  original-child restoration. No arbitrary URLs, school writes or ledger changes.
- Attachment dependencies require Node.js >=20.16.0; document third-party licenses.
- Tool surface: 10 default, 17 advanced, 14 setup, 21 combined.
- Empty bodies from explicitly audited JSON-required reads check authentication
  before the existing single same-account renewal/replay. Authenticated empty
  responses and malformed JSON remain format errors; writes, conference reads and
  empty-valid endpoints such as GetAllTasks are not reclassified.
- Resolve exact `AbsenceRecorded` and `LeaveRequestUpdated` references automatically
  in collection, with verified child context and original-selection restoration.
  Add opt-in read-only `infomentor_get_attendance_detail` and public attendance
  schemas/types. Attendance uses bounded JSON POST list reads and exact record IDs;
  missing or malformed records remain pending.
- Resolve `CalendarV2UpcomingEvent` in collection and exact/week reads through shared
  calendar metadata and route validation; reject ambiguous event IDs.
- Retain conference and unknown references as inspectable pending details rather
  than silently acknowledging them. Preserve legacy message-only metadata status.
- Normalize nullish timetable presentation notes while retaining essential-field
  validation and skipped-row reporting.
- Clarify that opening parent comments may update provider unread/read state even
  though the comment text is not edited.
- Document limits: `ConferenceAvailable` can return empty bodies with valid
  authentication and remains pending; `GroupTimeline` is unavailable in some
  account contexts and is not implemented; scanned PDFs require external OCR;
  notification reads do not establish all due homework. Persistent MCP clients
  must reload to receive the new tool surface.

## 1.2.0

- Item-local notification detail failures return `detailStatus: "pending"` with
  a safe `detailError` while complete items can proceed. Pending details retry
  on unchanged scans after cursor advancement and emit recovered content.
- Authentication, account/child context, cancellation and other systemic failures
  continue to fail closed without advancing the collector cursor.
- Added the opt-in read-only `infomentor_get_calendar_week` and public calendar
  week schemas/types. Whole-week CalendarV2 links now resolve automatically in
  high-level collection as `detail.kind: "calendar_week"`, preserving exact
  entries and allowing empty weeks without guessing one event.
- Week reads validate explicit ISO year/week, verify child/account context after
  the feed read, share calendar feed caches, and restore the original selection.
  Incomplete feeds stay pending and are retried; exact-event reads remain strict.
- The source tool surface is 9 default, 15 advanced, 13 setup, or 19 combined.
  These changes are included in npm `1.2.0`.

## 1.1.0

- Child-context-dependent overview, message, and notification reads can receive
  an explicit `childId`; the client selects and verifies that child before the
  request and reports the effective selected child in the result.
- Updated public tool descriptions and instructions to treat child selection
  as mutable session state rather than trusting a previous selection.
- Added `infomentor_search_news` for one-child, inclusive date-bounded news
  searches without running the account-wide collector.
- `infomentor_collect_updates` now avoids unchanged message bodies and unchanged
  notification detail resolution while preserving its account-wide cursor
  semantics.
- Legacy collection snapshots are upgraded without replaying unchanged items;
  partial feeds preserve their previous baselines and detail failures leave the
  cursor retryable.

## 1.0.0

- First standalone release of the Swedish InfoMentor MCP server.
- Eight everyday tools are available by default; lower-level detail tools and
  account setup tools are independently opt-in.
- `infomentor_collect_updates` is the preferred high-level workflow and resolves
  supported `NewsItem` and `CalendarV2` notifications automatically.
- Fritidsschema time and parent-comment writes are narrow, explicit, and verified
  by exact read-back.
- Source checkout support uses Bun; the npm distribution targets Node.js 20+.
- The MCP contains InfoMentor access only. Google Calendar synchronization and
  other downstream side effects are intentionally outside this package.
