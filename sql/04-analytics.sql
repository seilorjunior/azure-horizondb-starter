-- Native PostgreSQL analytics.
SELECT resolved, count(*) AS observations
FROM public.horizon_lab_field_note
GROUP BY resolved
ORDER BY resolved;

-- Application data is separate from the synthetic exercise table.
-- Run only as the lab administrator, not from an unscoped public API.
SELECT resolved, count(*) AS observations
FROM field_notes.note
GROUP BY resolved
ORDER BY resolved;
