-- The calendar sync manager (PL-134, Sync Manager). Server-side only like the other calendar tables:
-- never in exports or snapshots, and left out of backups.
--
-- A link can be paused, by its person or by the delete guard (a run that would delete more than 20
-- on either side), with what the guard counted. Allow once lets the next run delete anyway.
-- items_tag_id is the tag a link's kept items were made with: going Off from Sync keeps them, and
-- Sync again with that tag goes on from them (the normal three-way merge) instead of starting over.
ALTER TABLE calendar_links ADD COLUMN paused_at INTEGER;
ALTER TABLE calendar_links ADD COLUMN pause_reason TEXT;
ALTER TABLE calendar_links ADD COLUMN pause_detail TEXT;
ALTER TABLE calendar_links ADD COLUMN allow_deletes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE calendar_links ADD COLUMN items_tag_id TEXT;
-- What isn't plain synced, per link: the person's standing choices (a task left out, an event
-- skipped), their requests the next run uses up (retry, import, pair again, unpair), and what a run
-- found (needs attention, with the reason). One row per mark of a task or event.
CREATE TABLE calendar_marks (
    link_id    TEXT NOT NULL,
    kind       TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    mark       TEXT NOT NULL,
    reason     TEXT,
    data_json  TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (link_id, kind, subject_id, mark)
);
-- Each run that changed something, and each action, per link; kept 30 days. Holds task titles, so
-- it goes with its link and its person.
CREATE TABLE calendar_history (
    id           TEXT PRIMARY KEY,
    batch_id     TEXT NOT NULL,
    account_id   TEXT NOT NULL,
    link_id      TEXT NOT NULL,
    kind         TEXT NOT NULL,
    action       TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    undo_json    TEXT,
    created_at   INTEGER NOT NULL
);
CREATE INDEX calendar_history_account ON calendar_history (account_id, created_at);
CREATE INDEX calendar_history_link ON calendar_history (link_id, created_at);
CREATE INDEX calendar_history_batch ON calendar_history (batch_id);
