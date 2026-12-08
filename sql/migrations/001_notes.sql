CREATE SCHEMA IF NOT EXISTS field_notes;

CREATE TABLE IF NOT EXISTS field_notes.note (
    id uuid PRIMARY KEY,
    owner_id varchar(255) NOT NULL,
    title varchar(120) NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
    body varchar(2000) NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
    resolved boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS note_owner_id_id ON field_notes.note (owner_id, id);
