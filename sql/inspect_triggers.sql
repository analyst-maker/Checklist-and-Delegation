-- ============================================================
-- READ-ONLY inspection. Nothing here changes any data or object.
-- Run each block in the Supabase SQL Editor and send back the output.
--
-- Goal: find EVERY place that creates rows in "Checklist", so the
-- time-carrying fix can be applied to all of them, not just the
-- daily generator.
-- ============================================================


-- ------------------------------------------------------------
-- 1) All triggers on the task tables
--    tgenabled: 'O' = enabled (normal), 'D' = DISABLED
-- ------------------------------------------------------------
SELECT
    c.relname                  AS on_table,
    t.tgname                   AS trigger_name,
    t.tgenabled                AS enabled_flag,
    p.proname                  AS calls_function,
    pg_get_triggerdef(t.oid)   AS definition
FROM pg_trigger t
JOIN pg_class     c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc      p ON p.oid = t.tgfoid
WHERE NOT t.tgisinternal
  AND n.nspname = 'public'
ORDER BY c.relname, t.tgname;


-- ------------------------------------------------------------
-- 2) Every function whose body inserts into "Checklist"
--    This catches generators/triggers I may not know about.
-- ------------------------------------------------------------
SELECT
    p.proname                                  AS function_name,
    pg_get_function_identity_arguments(p.oid)  AS arguments,
    p.prosecdef                                AS is_security_definer,
    p.prosrc LIKE '%Task Start Date%'          AS touches_start_date,
    LENGTH(p.prosrc)                           AS source_length
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prosrc ILIKE '%INSERT INTO%Checklist%'
ORDER BY p.proname;


-- ------------------------------------------------------------
-- 3) Full source of any function found in step 2.
--    Replace the name below and re-run for each one.
-- ------------------------------------------------------------
-- SELECT pg_get_functiondef(p.oid)
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname = 'PASTE_FUNCTION_NAME_HERE';


-- ------------------------------------------------------------
-- 4) What is actually scheduled? (pg_cron)
--    Shows which generator the schedule really calls.
--    Errors with "relation cron.job does not exist" if pg_cron is off
--    — in that case the job runs from somewhere else (Edge Function,
--    external cron, Apps Script), which is useful to know too.
-- ------------------------------------------------------------
SELECT jobid, schedule, command, nodename, active
FROM cron.job
ORDER BY jobid;


-- ------------------------------------------------------------
-- 5) Recent cron run history (only if step 4 worked)
-- ------------------------------------------------------------
-- SELECT jobid, status, return_message, start_time, end_time
-- FROM cron.job_run_details
-- ORDER BY start_time DESC
-- LIMIT 20;
