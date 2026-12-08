-- Synthetic records only. This table is independent of the notebook app.
BEGIN;

CREATE TABLE IF NOT EXISTS public.horizon_lab_field_note (
    id uuid PRIMARY KEY,
    title varchar(120) NOT NULL,
    body varchar(2000) NOT NULL,
    resolved boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO public.horizon_lab_field_note (id, title, body)
VALUES
    ('10000000-0000-4000-8000-000000000001', 'Stable endpoint', 'Compute and durable data have independent lifecycles.'),
    ('10000000-0000-4000-8000-000000000002', 'Analytical freshness', 'Mirroring is asynchronous, not a synchronous transaction participant.'),
    ('10000000-0000-4000-8000-000000000003', 'Identity boundary', 'The current preview permits PostgreSQL connections only for the creator.')
ON CONFLICT (id) DO NOTHING;

COMMIT;

SELECT id, title, resolved, updated_at
FROM public.horizon_lab_field_note
ORDER BY id;
