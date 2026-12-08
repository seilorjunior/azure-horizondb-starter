ALTER TABLE field_notes.note
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);

CREATE TABLE field_notes.note_request (
    owner_id varchar(255) NOT NULL,
    request_key uuid NOT NULL,
    request_hash char(64) NOT NULL,
    note_id uuid NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (owner_id, request_key)
);

CREATE INDEX note_request_expiry ON field_notes.note_request (owner_id, expires_at);
