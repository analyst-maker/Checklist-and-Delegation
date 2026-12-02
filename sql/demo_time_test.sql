-- ============================================================
-- DEMO / TEST: does the template's time reach the generated task?
-- Run one step at a time in the Supabase SQL Editor.
--
-- Note: the generator does not "fire" at the task's time. It runs
-- once (cron 20:30 UTC = 02:00 IST) and stamps each new row with the
-- template's time. This test proves that stamping works.
-- ============================================================


-- ------------------------------------------------------------
-- STEP 1 — pick a template to test with.
-- Note down one "Task ID" from the result.
-- ------------------------------------------------------------
SELECT "Task ID", "Name", "Task Description", "Task Start date", "Frequency", "Last Date"
FROM "Unique"
WHERE LOWER(TRIM("Frequency")) = 'daily'
ORDER BY "Task ID"
LIMIT 5;


-- ------------------------------------------------------------
-- STEP 2 — set that template's time to 10 minutes from now (IST),
-- and clear "Last Date" so the same-day guard lets it run again.
--
-- >>> REPLACE 123 WITH THE Task ID YOU PICKED <<<
-- ------------------------------------------------------------
UPDATE "Unique"
SET "Task Start date" =
        to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date, 'DD/MM/YYYY')
        || ' '
        || to_char((NOW() AT TIME ZONE 'Asia/Kolkata') + interval '10 minutes', 'HH24:MI:SS'),
    "Last Date" = NULL
WHERE "Task ID" = 123
RETURNING "Task ID", "Name", "Task Start date", "Last Date";


-- ------------------------------------------------------------
-- STEP 3 — run the generator by hand (same call the cron makes)
-- ------------------------------------------------------------
SELECT public.generate_daily_checklist_tasks();


-- ------------------------------------------------------------
-- STEP 4 — look at what was created.
-- "Task Start Date" should read "DD/MM/YYYY HH:MM:SS" with the time
-- you set in step 2 — not a bare date.
-- ------------------------------------------------------------
SELECT "Task ID", "Name", "Tast Descriptions", "Task Start Date", "Freq", "Work Type"
FROM "Checklist"
ORDER BY "Task ID" DESC
LIMIT 20;


-- ------------------------------------------------------------
-- STEP 5 — now check the ordering rule (9:00 before 10:00).
-- Give three templates three different times, clear their Last Date,
-- re-run step 3, then view them sorted.
--
-- >>> REPLACE THE THREE IDs <<<
-- ------------------------------------------------------------
-- UPDATE "Unique" SET "Task Start date" = to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date,'DD/MM/YYYY') || ' 09:00:00', "Last Date" = NULL WHERE "Task ID" = 101;
-- UPDATE "Unique" SET "Task Start date" = to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date,'DD/MM/YYYY') || ' 10:00:00', "Last Date" = NULL WHERE "Task ID" = 102;
-- UPDATE "Unique" SET "Task Start date" = to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date,'DD/MM/YYYY') || ' 08:30:00', "Last Date" = NULL WHERE "Task ID" = 103;
-- SELECT public.generate_daily_checklist_tasks();
-- SELECT "Task ID", "Name", "Task Start Date"
-- FROM "Checklist"
-- ORDER BY "Task Start Date";          -- 08:30 -> 09:00 -> 10:00


-- ============================================================
-- CLEANUP — remove the rows this test created
-- ============================================================
-- Deletes every Checklist row for today. Only safe while you are
-- testing on an empty table; it does NOT touch the Unique templates.
--
-- DELETE FROM "Checklist"
-- WHERE "Task Start Date" LIKE to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date, 'DD/MM/YYYY') || '%';
