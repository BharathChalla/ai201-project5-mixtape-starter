# Mixtape Bug Hunt — Submission

## AI Usage

I used Claude Code throughout this project, mostly for navigation and explanation rather than for guessing at bugs directly:

- **Orientation**: I had Claude read `models.py`, `app.py`, and every file in `routes/` and `services/` and summarize what each module is responsible for, before I looked at any of the five issues. This is what the codebase map below is based on.
- **Tracing call chains**: For each issue, I asked Claude to trace the route → service (→ service) call chain so I knew which function actually computed the value in question, rather than guessing from the route name alone (e.g. confirming that `routes/songs.py`'s `rate` endpoint calls `notification_service.rate_song()`, not a separate rating service).
- **Verifying, not diagnosing, suspicious code**: Once I'd spotted a specific suspicious line myself (the `weekday() != 6` clause in `streak_service.py`, the `[:-1]` slice in `playlist_service.py`, the missing `create_notification()` call in `rate_song()`), I asked Claude to explain what the surrounding code does and to compare it against the docstring's stated contract, to confirm my read before changing anything.
- **Where I had to override the AI / dig further myself**: For Issue #3 (search duplicates), the obvious hypothesis — an `outerjoin` to `song_tags` fanning a multi-tag song out into duplicate rows — is what the code and the existing test comments (`# Should be 1, bug causes it to be 3`) both point to. When I actually reproduced it (both via a direct query and via `curl` against the running app), **no duplicate ever appeared**, because this project's pinned SQLAlchemy version (2.0.51) applies automatic de-duplication of repeated primary-entity rows in legacy `Query.all()` calls. I verified this independently (not from the AI) by joining `Song` to `ListeningEvent`, a genuine one-to-many relationship, and confirming a song with two listening events still came back only once. I decided this was still worth fixing — the join was doing nothing for the filter and made correctness depend on an ORM behavior I only discovered by testing it directly — but I documented that the *live symptom* did not reproduce, rather than reporting a fix for something I'd only seen fail in theory.
- I did not paste any function into an AI tool and ask "what's the bug" before reading it myself. Every fix below started from reading the docstring as a contract and finding the line that violated it.

---

## Codebase Map

**`app.py`** — Flask application factory (`create_app`). Initializes `SQLAlchemy`, registers four blueprints (`songs`, `playlists`, `users`, `feed`), and calls `db.create_all()`. No business logic lives here.

**`models.py`** — Defines six entities: `User`, `Tag`, `Song`, `ListeningEvent`, `Rating`, `Playlist`, `Notification`, plus three association tables: `friendships` (symmetric many-to-many between users), `song_tags` (many-to-many between songs and tags), and `playlist_entries` (many-to-many between playlists and songs, but with extra columns — `position`, `added_by`, `added_at` — so it doubles as an ordered join table, not a plain association). `Rating` has a `UniqueConstraint(user_id, song_id)`, so a user can only have one rating per song — rating again *updates* the existing row rather than inserting a new one. Models only define schema; no calculations happen here.

**`routes/`** — Thin HTTP layer. Each route parses the request, calls exactly one service function, and formats the response as JSON. None of the routes contain calculations or branching logic beyond input validation and try/except around `ValueError` for 404/400 responses.
- `songs.py` — search, song detail, rate, listen.
- `playlists.py` — create playlist, get playlist detail/songs, add song to playlist.
- `users.py` — user detail, streak, notifications, mark-as-read.
- `feed.py` — friends-listening-now, activity feed.

**`services/`** — All application logic lives here.
- `streak_service.py` — `record_listening_event()` creates a `ListeningEvent` and calls `update_listening_streak()`, which compares today's date to `user.last_listened_at` and increments/resets/no-ops the streak.
- `feed_service.py` — `get_friends_listening_now()` finds the user's friends, pulls their `ListeningEvent`s newer than a cutoff (`RECENT_THRESHOLD`), and keeps only the most recent event per friend. `get_activity_feed()` is similar but has no recency cutoff — it's just "last N events."
- `search_service.py` — `search_songs()` filters `Song` by title/artist (case-insensitive substring match) and returns each match's dict (which includes its tags, loaded through the `Song.tags` relationship).
- `notification_service.py` — `create_notification()` is the single low-level "insert a Notification row" primitive. `add_to_playlist()` and `rate_song()` are both higher-level actions that mutate other data *and* are supposed to call `create_notification()` afterward to alert the song's original sharer.
- `playlist_service.py` — `get_playlist_songs()` joins `Song` to `playlist_entries` and orders by `position` to return the playlist in the order songs were added.

**Pattern I noticed**: every route delegates immediately to a service function and does no computation itself — this made it fast to confirm "the bug isn't in the route" for all five issues just by reading the route file first. Every model has a `to_dict()` method used directly as the JSON response shape, so routes never do ad-hoc serialization either.

**Data flow — a friend rates a shared song** (this is the flow behind Issue #4): `POST /songs/<song_id>/rate` in `routes/songs.py` reads `user_id` and `score` from the JSON body and calls `notification_service.rate_song(user_id, song_id, score)`. That function validates the score range, looks up the `Song` and the rating `User`, and either updates an existing `Rating` row (enforced unique by `(user_id, song_id)`) or inserts a new one, then commits. **Before my fix**, that was the entire function — no notification was ever created for the song's original sharer, even though the parallel action `add_to_playlist()` (used for `POST /playlists/<id>/songs`) does call `create_notification()` after mutating the playlist. Both functions live in the same file and follow the same "look up entities → mutate → commit" shape, which is what made the missing final step stand out once I compared the two side by side.

---

## Root Cause Analysis

### Issue #1 — My listening streak keeps resetting

**How I reproduced it**: I ran `python -m pytest tests/test_streaks.py`, which the starter repo already ships with (`test_streak_increments_on_sunday`). It failed before any fix: a user who listens on Saturday (streak → 1) and then on Sunday (a consecutive day) ended up with a streak of 1 again instead of 2. I confirmed this independently by calling `update_listening_streak()` directly in a Python shell with a Saturday `datetime` followed by a Sunday `datetime` exactly one day later.

**How I found the root cause**: I opened `services/streak_service.py` and read `update_listening_streak()`'s docstring first: "If the user listened yesterday: streak increments by 1." Then I read the code with that promise in mind:
```python
elif days_since_last == 1 and today.weekday() != 6:
    user.listening_streak += 1
else:
    user.listening_streak = 1
```
`days_since_last == 1` is exactly "listened yesterday" — the docstring's condition for incrementing. But the code adds `and today.weekday() != 6`, which has no mention anywhere in the docstring. The moment I saw a condition in the code with no counterpart in the contract, I was confident that was the bug, not just a suspicious line — because there's no legitimate streak rule described anywhere that depends on the day of the week.

**The root cause**: Python's `date.weekday()` returns `6` for Sunday. The increment branch required *both* "listened yesterday" *and* "today is not Sunday." Whenever a user's consecutive-day listen happened to land on a Sunday, the `and` condition was false, so execution fell through to the `else` branch and reset the streak to 1 — even though the user had listened on consecutive days, which is exactly the case the streak is supposed to reward.

**My fix and side-effect check**: I removed `and today.weekday() != 6`, leaving `elif days_since_last == 1:` to increment on any consecutive day, matching the docstring exactly. I re-ran the full `test_streaks.py` suite (all 5 tests, including same-day no-op and skip-a-day reset) to confirm the Saturday→Sunday case now increments while the other streak rules (no double-count same day, reset after a skipped day, streak starts at 1) still hold. I did not touch `record_listening_event()` or `get_streak()`, since neither contains date logic.

---

### Issue #5 — The last song in a playlist never shows up

**How I reproduced it**: I ran `python -m pytest tests/test_playlists.py`, which the starter repo already ships with. `test_playlist_returns_all_songs` failed: a playlist seeded with 5 songs returned only 4 from `get_playlist_songs()`. I also reproduced it live — after seeding, I called `GET /playlists/<id>/songs` on a playlist with 7 songs and counted 6 in the response.

**How I found the root cause**: `routes/playlists.py`'s `get_songs()` route calls `playlist_service.get_playlist_songs()` directly with no extra logic. In `services/playlist_service.py`, the docstring for `get_playlist_songs()` says "Songs are returned in the order they were added" and "**Note: This function returns all songs in the playlist**" — an explicit contract about completeness. The query itself (`order_by(asc(playlist_entries.c.position))`) looked correct. The last line was where the contract broke:
```python
return [song.to_dict() for song in songs[:-1]]
```

**The root cause**: `songs[:-1]` slices off the last element of the correctly-ordered, correctly-filtered query result before serializing it. This isn't a query bug — the SQL is right, the ordering is right — it's a post-query slice that unconditionally drops the final song in *every* playlist, regardless of length, contradicting the function's own docstring ("returns all songs in the playlist").

**My fix and side-effect check**: I changed the return line to `[song.to_dict() for song in songs]`, removing the slice. I re-ran `test_playlists.py`, including `test_empty_playlist_returns_empty_list` (an empty list sliced with `[:-1]` is still `[]`, so that edge case was never affected — confirming this bug only manifested for non-empty playlists) and `test_playlist_returns_songs_in_order` (confirms ordering is untouched by this change). I also spot-checked `get_playlist()` and `get_user_playlists()` in the same file, which don't touch the songs list at all, so they were never affected.

---

### Issue #4 — I got notified when a friend added my song to a playlist but not when they rated it

**How I reproduced it**: With the app running, I rated a seeded song (`POST /songs/<song_id>/rate`) as a user other than the song's sharer, then called `GET /users/<sharer_id>/notifications` for the sharer. The rating request succeeded (201, with the correct `Rating` object back), but the sharer's notification list was unchanged — still just the one pre-seeded `song_added_to_playlist` notification, with no new entry.

**How I found the root cause**: Per the project hint, I compared the working pattern (`add_to_playlist`) to the broken one (`rate_song`) line by line in `services/notification_service.py`. `add_to_playlist()` ends with:
```python
if song.shared_by != added_by_user_id:
    create_notification(user_id=song.shared_by, notification_type="song_added_to_playlist", body=...)
```
`rate_song()` has no equivalent block at all — it validates the score, upserts the `Rating`, commits, and returns. There is no missing import, no typo, no wrong field being read; the notification step simply doesn't exist in this function. This is the "architectural" root cause the hint pointed at: one action in the notification service follows the mutate-then-notify pattern, and the other action never adopted it.

**The root cause**: `rate_song()` persists the `Rating` but never calls `create_notification()`, unlike the structurally identical `add_to_playlist()`, which does call it after its own mutation. The feature was implemented for one user action (adding to a playlist) and never extended to the other (rating), even though both are described in the module's own docstring as things that should notify the sharer ("Notifications are generated when friends interact with a user's shared songs").

**My fix and side-effect check**: I added the same "notify if not self" block used in `add_to_playlist()`, placed after `db.session.commit()` so it only fires once the rating is actually persisted, using a new `notification_type="song_rated"`. I wrote `tests/test_notifications.py` as a regression test, confirmed it fails against the pre-fix code (`git stash` back to the old `notification_service.py` and re-ran — it failed with `assert 0 == 1`), then confirmed it passes after the fix. I also added a second test confirming a user rating *their own* shared song does **not** generate a self-notification, mirroring the existing self-exclusion check in `add_to_playlist()`. Ran the full `pytest tests/` suite afterward to confirm nothing else in the notification or rating flow broke.

---

### Issue #2 — Friends Listening Now shows people from yesterday

**How I reproduced it**: I looked at `nova`'s friends after seeding and picked `darius`, who has a friend (`nova`) with a `ListeningEvent` from **2 hours ago** and no more-recent event to mask it. `GET /feed/<darius_id>/listening-now` returned `nova` in the "listening now" list with a `listened_at` timestamp 2 hours in the past — clearly not "now" by any reasonable reading of the feature name, and, depending on what time of day the request happens to land, easily "yesterday" on the calendar even though it's within a 24-hour window.

**How I found the root cause**: `routes/feed.py`'s `listening_now()` calls `feed_service.get_friends_listening_now()` with no other logic. That function's docstring just says "listened to something recently" without defining "recently" — so I looked at how "recently" is defined in the code itself:
```python
RECENT_THRESHOLD = timedelta(hours=24)
...
cutoff = datetime.now(timezone.utc) - RECENT_THRESHOLD
...
.filter(ListeningEvent.listened_at >= cutoff)
```
The seed script's own comments were the confirming signal: it labels events 10–20 minutes old as "should appear in listening now" and labels events starting at 2 hours old as "should NOT appear in listening now after fix" — i.e., the person who wrote the seed data already expected a much shorter window than 24 hours to be the correct behavior.

**The root cause**: `RECENT_THRESHOLD` is defined as a full 24 hours, which is far too wide a window for a feature whose entire premise is "who is listening *right now*." Any listen from anywhere in the past day passes the filter and gets presented identically to a listen from 30 seconds ago (subject only to the per-friend dedup keeping each friend's single most recent event). Since a "day" doesn't align with "this moment," a listen from several hours ago — easily from the previous calendar day depending on when the request is made — shows up indistinguishable from someone listening in real time.

**My fix and side-effect check**: I narrowed `RECENT_THRESHOLD` from `timedelta(hours=24)` to `timedelta(minutes=30)`, which is consistent with how the seed data itself defines "recent" vs. "old" events. After reseeding, `darius`'s feed no longer includes `nova`'s 2-hour-old event, and still correctly includes `simone`'s genuinely-recent (15-minutes-old) event. I re-ran `get_activity_feed()`'s manual check separately (via `/feed/<id>/activity`) to confirm it was unaffected, since that function intentionally has no recency filter at all and wasn't touched by this change. I did not write an automated regression test for this one — there's no existing `test_feed.py` in the starter, and building one requires seeding events at controlled offsets, which I did instead via manual `curl` reproduction against the seeded data.

---

### Issue #3 — The same song keeps showing up twice in search

**How I reproduced it**: The starter ships `tests/test_search.py`, including `test_search_no_duplicates_multi_tag_song`, whose comment says "Should be 1, bug causes it to be 3" for a song seeded with three tags. Running `pytest tests/test_search.py` before any fix, **all 5 tests passed** — no duplicate ever appeared. I reproduced the same non-result live: I called `GET /songs/search?q=Crown` against a seeded song with 3 tags, and got `"count": 1` with a single result, not 3.

**How I found (and then had to re-evaluate) the root cause**: `search_service.py`'s `search_songs()` does:
```python
db.session.query(Song).outerjoin(song_tags, Song.id == song_tags.c.song_id).filter(...).all()
```
Joining to `song_tags` without filtering on it is the classic pattern that fans a `Song` row out once per matching tag row — a song with 3 tags should produce 3 joined rows for the same `Song`. That's a real, well-known SQLAlchemy pitfall, and it's clearly what the test comments and the project hint ("the bug is conditional — think about what conditions trigger the second code path") are describing. But when I checked the actual row count returned by `db.session.query(Song)...all()` versus a raw `select()` core query on the same join, the **raw SQL returned 3 rows** (the same song's ID three times) while the **ORM `Query.all()` returned only 1**. I confirmed this is because this project's pinned SQLAlchemy version (2.0.51) applies automatic de-duplication of repeated primary-entity rows for the legacy `Query` interface (`session.query(Model)`) — I verified this independently by joining `Song` to `ListeningEvent` (an unrelated one-to-many relationship) and confirming a song with two listening events also came back only once through `Query.all()`, even with no `.distinct()` anywhere.

**The root cause**: The join to `song_tags` in `search_songs()` is dead weight — the `WHERE` clause only ever filters on `Song.title`/`Song.artist`, never on anything from `song_tags`, so the join contributes nothing to the query's correctness and only adds risk of row fan-out for multi-tag songs. In this specific dependency version, that risk doesn't surface as a visible bug because of an ORM implementation detail (`Query.all()`'s implicit de-duplication) that the join's author likely wasn't relying on deliberately — the code has no `.distinct()` anywhere, which is what you'd write if you *intended* to depend on de-duplication. It's a latent bug: correct behavior today, by accident of ORM internals rather than by design, and it would break the moment someone rewrote the query with SQLAlchemy 2.0-style `select()`/`session.execute()`, which does **not** auto-dedupe and requires an explicit `.unique()`/`.distinct()`.

**My fix and side-effect check**: Since the join was never needed for filtering, I removed it entirely rather than papering over it with `.distinct()`, along with the now-unused `Tag`/`song_tags` imports. Search results no longer depend on join fan-out or on the ORM's de-duplication behavior at all. I re-ran `tests/test_search.py` (all 5 tests, including the no-tag and single-tag cases) and manually re-checked `/songs/search?q=Crown` and `/songs/search?q=Harlem` against multi-tag songs afterward — both still return each song exactly once, with their tags intact (tags come from the separate `Song.tags` relationship used in `to_dict()`, not from the join I removed). I want to be transparent that I could not observe a live duplicate before this fix, per the project's own guidance to try a different bug if one doesn't reproduce — I kept working this one because the fix was small, safe, and removed a real fragility even though the visible symptom wasn't present in this environment.

---

## Commits

All five fixes are on `bugfix/mixtape`, one commit per fix, conventional `fix:` format:

```
c55b9e7 fix: remove unnecessary outerjoin to song_tags in search_songs
9e3549c fix: shrink listening-now window from 24 hours to 30 minutes
5a06b69 fix: notify song sharer when a friend rates their song
90ba05e fix: stop dropping the last song from playlist listings
ad19323 fix: don't reset listening streak when the consecutive day is a Sunday
```

On top of those, `b92204b` adds this submission doc, and `4256263`/`e5133ce`/`12a7624` add a small standalone demo UI (not part of the graded bug-hunt work — a frontend that exercises the fixed endpoints, kept as separate `feat:` commits so it's clearly distinguishable from the five fixes). Full `git log --oneline bugfix/mixtape`:

![git log --oneline on bugfix/mixtape](git-log-oneline.png)

## Regression Test

`tests/test_notifications.py` was added as a new regression test for Issue #4 (it did not exist in the starter repo). It asserts that rating a friend's shared song creates a `song_rated` notification for the sharer, and that rating your own song does not self-notify. I confirmed it fails against the pre-fix code and passes after the fix.
