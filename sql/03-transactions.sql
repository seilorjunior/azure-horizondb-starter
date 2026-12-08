-- The first mutation is intentionally rolled back.
BEGIN;
UPDATE public.horizon_lab_field_note
SET title = 'THIS CHANGE MUST NOT PERSIST'
WHERE id = '10000000-0000-4000-8000-000000000001';
ROLLBACK;

-- Repeating this publish step produces the same resolved state.
BEGIN;
UPDATE public.horizon_lab_field_note
SET resolved = true, updated_at = clock_timestamp()
WHERE id = '10000000-0000-4000-8000-000000000001'
  AND resolved = false;
COMMIT;

SELECT
    count(*) = 3 AS three_seed_records,
    count(*) FILTER (WHERE resolved) = 1 AS one_resolved_record,
    count(*) FILTER (WHERE NOT resolved) = 2 AS two_open_records,
    bool_and(title <> 'THIS CHANGE MUST NOT PERSIST') AS rollback_preserved_titles,
    max(updated_at) AS latest_source_update
FROM public.horizon_lab_field_note
WHERE id IN (
    '10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000002',
    '10000000-0000-4000-8000-000000000003'
);
