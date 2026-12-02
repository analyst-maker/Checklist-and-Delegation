-- ============================================================
-- Carry the template's TIME into auto-generated Checklist rows
--
-- Target: public.generate_daily_checklist_tasks()  <-- the function
-- actually installed and running on this database. (An older
-- generate_checklist_tasks(DATE) may also exist in schema.sql; it is
-- NOT what runs, so this patch deliberately leaves it alone.)
--
-- Problem this fixes:
--   The generator wrote "Task Start Date" as today_str — date only.
--   The time set on the "Unique" template was dropped, so every
--   recurring task arrived without a time and could not be ordered
--   9:00 AM before 10:00 AM.
--
-- After this patch:
--   Set the time once on the Unique template ("Task Start date",
--   e.g. "30/11/2026 09:40:00") and every future generated task
--   inherits 09:40:00. Templates with no time fall back to 18:00:00.
--
-- Everything else in the function is unchanged: the Sunday check,
-- the Holiday List check, all 8 frequency rules, the future-start
-- guard and the same-day re-run guard are reproduced verbatim.
-- Only the lines marked "-- CHANGED" / "-- ADDED" differ.
--
-- Safe to re-run.
-- ============================================================


-- ------------------------------------------------------------
-- 1) Helper: pull "HH:MM[:SS]" out of "DD/MM/YYYY HH:MM[:SS]".
--    Returns p_default when the value carries no time at all.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.extract_time_or_default(
    d_text text,
    p_default text DEFAULT '18:00:00'
)
RETURNS text AS $$
DECLARE
    m text;
BEGIN
    IF d_text IS NULL OR TRIM(d_text) = '' THEN
        RETURN p_default;
    END IF;

    -- First HH:MM:SS, else first HH:MM. Two plain patterns with no
    -- parentheses at all, so substring() always returns the whole match.
    m := SUBSTRING(TRIM(d_text) FROM '[0-9]{1,2}:[0-9]{2}:[0-9]{2}');
    IF m IS NULL THEN
        m := SUBSTRING(TRIM(d_text) FROM '[0-9]{1,2}:[0-9]{2}');
        IF m IS NULL THEN
            RETURN p_default;
        END IF;
        m := m || ':00';
    END IF;

    -- Zero-pad a single-digit hour: "9:05:00" -> "09:05:00"
    IF m ~ '^[0-9]:' THEN
        m := '0' || m;
    END IF;

    RETURN m;
EXCEPTION WHEN OTHERS THEN
    RETURN p_default;
END;
$$ LANGUAGE plpgsql IMMUTABLE;


-- ------------------------------------------------------------
-- 2) The daily generator
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generate_daily_checklist_tasks()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
    -- Current IST Date & Time (India Timezone)
    today_ist date := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
    today_str text := to_char(today_ist, 'DD/MM/YYYY');
    now_ts text := to_char(NOW() AT TIME ZONE 'Asia/Kolkata', 'DD/MM/YYYY, HH24:MI:SS');

    today_d integer := EXTRACT(DAY FROM today_ist)::integer;
    today_m integer := EXTRACT(MONTH FROM today_ist)::integer;
    today_y integer := EXTRACT(YEAR FROM today_ist)::integer;

    holiday_record record;
    tpl record;
    tpl_j jsonb;
    tasks_count integer := 0;
    max_task_id integer := 0;
    curr_task_id integer := 0;

    freq text;
    last_d text;
    start_d text;
    start_date_obj date;
    last_date_obj date;

    target_day integer;
    target_month integer;
    months_diff integer;
    diff_days integer;

    tpl_name text;
    tpl_desc text;
    tpl_dept text;
    tpl_given_by text;
    tpl_reminder text;
    tpl_attachment text;
    tpl_work_type text;
    is_due boolean;

    row_start_str text;   -- ADDED: "DD/MM/YYYY HH:MM:SS" written to the new row
BEGIN
    -- --------------------------------------------------------------------------
    -- 🛑 CHECK 1: SUNDAY CHECK (Sunday ko task generate nahi hoga)
    -- --------------------------------------------------------------------------
    IF EXTRACT(DOW FROM today_ist) = 0 THEN
        RETURN 'Skipped: Aaj Sunday hai (' || today_str || '), isliye tasks generate nahi huye.';
    END IF;

    -- --------------------------------------------------------------------------
    -- 🛑 CHECK 2: HOLIDAY LIST TABLE CHECK (Holiday par task generate nahi hoga)
    -- --------------------------------------------------------------------------
    SELECT * INTO holiday_record
    FROM "Holiday List"
    WHERE TRIM("Date") = today_str
    LIMIT 1;

    IF FOUND THEN
        RETURN 'Skipped: Aaj Holiday hai (' || today_str || ' - ' || COALESCE(holiday_record."Holiday", 'Holiday') || '), isliye tasks generate nahi huye.';
    END IF;

    -- --------------------------------------------------------------------------
    -- CHECKLIST KA HIGHEST NUMERIC TASK ID NIKAALEIN
    -- --------------------------------------------------------------------------
    SELECT COALESCE(MAX(NULLIF(regexp_replace("Task ID"::text, '\D', '', 'g'), '')::integer), 0)
    INTO max_task_id
    FROM "Checklist";

    curr_task_id := max_task_id;

    -- --------------------------------------------------------------------------
    -- UNIQUE TEMPLATES LOOP (All 7 Frequencies Evaluation)
    -- --------------------------------------------------------------------------
    FOR tpl IN SELECT * FROM "Unique" LOOP
        tpl_j := to_jsonb(tpl);

        tpl_name := TRIM(COALESCE(tpl_j->>'Name', ''));
        tpl_desc := TRIM(COALESCE(tpl_j->>'Task Description', tpl_j->>'Tast Descriptions', ''));

        -- Blank template skip karein
        IF tpl_name = '' OR tpl_desc = '' THEN
            CONTINUE;
        END IF;

        freq := LOWER(TRIM(COALESCE(tpl_j->>'Frequency', tpl_j->>'Freq', 'daily')));
        last_d := TRIM(COALESCE(tpl_j->>'Last Date', ''));
        start_d := TRIM(COALESCE(tpl_j->>'Task Start date', tpl_j->>'Task Start Date', ''));
        tpl_dept := COALESCE(tpl_j->>'Department', tpl_j->>'Firm', '');
        tpl_given_by := COALESCE(tpl_j->>'Given By', tpl_j->>'Give By', 'Admin');
        tpl_reminder := COALESCE(tpl_j->>'Enable Reminders', tpl_j->>'Enable Reminder', 'Yes');
        tpl_attachment := COALESCE(tpl_j->>'Require Attachment', tpl_j->>'Require Attatchment', 'No');
        tpl_work_type := COALESCE(tpl_j->>'Work Type', tpl_j->>'WorkType', tpl_j->>'work_type', '');

        -- ----------------------------------------------------------------------
        -- 🛑 CHECK 3: FUTURE START DATE PROTECTION
        -- (to_date() ignores any trailing time, so "30/11/2026 09:40:00" is fine)
        -- ----------------------------------------------------------------------
        start_date_obj := NULL;
        IF start_d != '' AND start_d IS NOT NULL THEN
            BEGIN
                start_date_obj := to_date(start_d, 'DD/MM/YYYY');
            EXCEPTION WHEN OTHERS THEN
                start_date_obj := NULL;
            END;
        END IF;

        IF start_date_obj IS NOT NULL AND today_ist < start_date_obj THEN
            CONTINUE;
        END IF;

        -- ----------------------------------------------------------------------
        -- 🛑 CHECK 4: SAME-DAY RE-RUN PROTECTION
        -- ----------------------------------------------------------------------
        IF last_d = today_str THEN
            CONTINUE;
        END IF;

        -- Last Date Parsing
        last_date_obj := NULL;
        IF last_d != '' AND last_d IS NOT NULL THEN
            BEGIN
                last_date_obj := to_date(last_d, 'DD/MM/YYYY');
            EXCEPTION WHEN OTHERS THEN
                last_date_obj := NULL;
            END;
        END IF;

        -- Target day & month calculation
        IF start_date_obj IS NOT NULL THEN
            target_day := EXTRACT(DAY FROM start_date_obj)::integer;
            target_month := EXTRACT(MONTH FROM start_date_obj)::integer;
        ELSIF last_date_obj IS NOT NULL THEN
            target_day := EXTRACT(DAY FROM last_date_obj)::integer;
            target_month := EXTRACT(MONTH FROM last_date_obj)::integer;
        ELSE
            target_day := 1;
            target_month := 1;
        END IF;

        -- Difference calculation
        IF last_date_obj IS NOT NULL THEN
            months_diff := (today_y - EXTRACT(YEAR FROM last_date_obj)::integer) * 12 + (today_m - EXTRACT(MONTH FROM last_date_obj)::integer);
            diff_days := (today_ist - last_date_obj);
        ELSE
            months_diff := 999;
            diff_days := 999;
        END IF;

        is_due := false;

        -- ----------------------------------------------------------------------
        -- 📅 EXACT FREQUENCY RULES
        -- ----------------------------------------------------------------------

        -- 1. DAILY
        IF freq = 'daily' THEN
            is_due := true;

        -- 2. WEEKLY (Har 7 din baad)
        ELSIF freq = 'weekly' THEN
            IF last_date_obj IS NULL OR diff_days >= 7 THEN
                is_due := true;
            END IF;

        -- 3. FORTNIGHTLY (Har 14 din baad)
        ELSIF freq = 'fortnightly' OR freq = 'fortnight' THEN
            IF last_date_obj IS NULL OR diff_days >= 14 THEN
                is_due := true;
            END IF;

        -- 4. MONTHLY (Agli mahine ki EXACT SAME TAREKH par, jaise 1st to 1st)
        ELSIF freq = 'monthly' THEN
            IF last_date_obj IS NULL THEN
                IF today_d = target_day THEN
                    is_due := true;
                END IF;
            ELSE
                IF months_diff >= 1 AND today_d = target_day THEN
                    is_due := true;
                END IF;
            END IF;

        -- 5. QUARTERLY (Har 3 Mahine baad exact date par)
        ELSIF freq = 'quarterly' OR freq = 'quarter' THEN
            IF last_date_obj IS NULL THEN
                IF today_d = target_day THEN
                    is_due := true;
                END IF;
            ELSE
                IF months_diff >= 3 AND today_d = target_day THEN
                    is_due := true;
                END IF;
            END IF;

        -- 6. HALF-YEARLY (Har 6 Mahine baad exact date par)
        ELSIF freq = 'half-yearly' OR freq = 'halfyearly' OR freq = 'half yearly' THEN
            IF last_date_obj IS NULL THEN
                IF today_d = target_day AND (today_m = target_month OR today_m = ((target_month + 5) % 12 + 1)) THEN
                    is_due := true;
                END IF;
            ELSE
                IF months_diff >= 6 AND today_d = target_day THEN
                    is_due := true;
                END IF;
            END IF;

        -- 7. YEARLY / ANNUAL (Har 1 Saal baad exact Date aur Month par)
        ELSIF freq = 'yearly' OR freq = 'annually' OR freq = 'annual' THEN
            IF last_date_obj IS NULL THEN
                IF today_d = target_day AND today_m = target_month THEN
                    is_due := true;
                END IF;
            ELSE
                IF months_diff >= 12 AND today_d = target_day AND today_m = target_month THEN
                    is_due := true;
                END IF;
            END IF;

        -- 8. END OF WEEKS / MONTH
        ELSIF freq = 'end-of-1st-week' AND today_d = 7 THEN
            is_due := true;
        ELSIF freq = 'end-of-2nd-week' AND today_d = 14 THEN
            is_due := true;
        ELSIF freq = 'end-of-3rd-week' AND today_d = 21 THEN
            is_due := true;
        ELSIF freq = 'end-of-4th-week' AND today_d = 28 THEN
            is_due := true;
        ELSIF freq = 'end-of-month' AND today_ist = (date_trunc('month', today_ist) + interval '1 month - 1 day')::date THEN
            is_due := true;
        END IF;

        -- ----------------------------------------------------------------------
        -- 🔒 SAFE INSERT & SYNC
        -- ----------------------------------------------------------------------
        IF is_due THEN
            -- ADDED: today's date + this template's own time
            row_start_str := today_str || ' ' || public.extract_time_or_default(start_d);

            -- Check Duplicate Before Insert
            IF NOT EXISTS (
                SELECT 1 FROM "Checklist"
                WHERE "Name" = tpl_name
                  AND COALESCE("Tast Descriptions", '') = tpl_desc
                  -- CHANGED: match the DATE part only. Stored values now carry a
                  -- time, so plain "= today_str" would never match and the
                  -- generator would insert a duplicate every single day.
                  AND "Task Start Date" LIKE today_str || '%'
            ) THEN
                curr_task_id := curr_task_id + 1;

                INSERT INTO "Checklist" (
                    "Task ID",
                    "Timestamp",
                    "Department",
                    "Given By",
                    "Name",
                    "Tast Descriptions",
                    "Task Start Date",
                    "Freq",
                    "Enable Reminders",
                    "Require Attachment",
                    "Work Type"
                ) VALUES (
                    curr_task_id,
                    now_ts,
                    tpl_dept,
                    tpl_given_by,
                    tpl_name,
                    tpl_desc,
                    row_start_str,        -- CHANGED: was today_str
                    freq,
                    tpl_reminder,
                    tpl_attachment,
                    tpl_work_type
                );

                tasks_count := tasks_count + 1;
            END IF;

            -- Update Last Date in Unique Table
            -- (stays date-only: CHECK 4 compares it against today_str)
            UPDATE "Unique"
            SET "Last Date" = today_str
            WHERE "Task ID" = tpl."Task ID";
        END IF;
    END LOOP;

    RETURN 'Success: Generated ' || tasks_count || ' task(s) for ' || today_str;
END;
$function$;


-- ============================================================
-- VERIFY (read-only) — run these after applying
-- ============================================================

-- a) Helper behaves as expected
-- SELECT public.extract_time_or_default('30/11/2026 09:40:00') AS keeps,  -- 09:40:00
--        public.extract_time_or_default('30/11/2026 9:05')     AS pads,   -- 09:05:00
--        public.extract_time_or_default('30/11/2026')          AS deflt,  -- 18:00:00
--        public.extract_time_or_default(NULL)                  AS nulls;  -- 18:00:00

-- b) Confirm to_date ignores the trailing time (CHECK 3 stays correct)
-- SELECT to_date('30/11/2026 18:00:00', 'DD/MM/YYYY');   -- expect 2026-11-30

-- c) Dry run the generator without keeping the rows
-- BEGIN;
--   SELECT public.generate_daily_checklist_tasks();
--   SELECT "Task ID", "Name", "Task Start Date", "Work Type"
--   FROM "Checklist" ORDER BY "Task ID" DESC LIMIT 20;
-- ROLLBACK;

-- d) Is there ALSO an insert-trigger on "Unique" that creates the first
--    task for a brand-new template? If this returns a row, send me its
--    source — it needs the same two changes.
-- SELECT t.tgname, c.relname, t.tgenabled, pg_get_triggerdef(t.oid)
-- FROM pg_trigger t
-- JOIN pg_class c ON c.oid = t.tgrelid
-- JOIN pg_namespace n ON n.oid = c.relnamespace
-- WHERE NOT t.tgisinternal AND n.nspname = 'public'
--   AND c.relname IN ('Unique', 'Checklist');
