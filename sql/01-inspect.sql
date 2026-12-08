-- Run against Azure HorizonDB's PostgreSQL endpoint using an authorized identity.
SELECT
    current_database() AS database_name,
    current_user AS effective_identity,
    current_setting('server_version') AS server_version,
    pg_backend_pid() AS session_id,
    clock_timestamp() AS observed_at;

SELECT extname, extversion
FROM pg_extension
ORDER BY extname;
