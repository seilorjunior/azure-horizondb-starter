ALTER TABLE field_notes.note
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE field_notes.note
    ALTER COLUMN created_at SET DEFAULT clock_timestamp();

CREATE INDEX note_owner_created_at_id
    ON field_notes.note (owner_id, created_at DESC, id DESC);

DROP INDEX field_notes.note_owner_id_id;
