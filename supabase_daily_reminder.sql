-- ==============================================================================
-- DAILY TASK REMINDER LOGS & SETTINGS (Run in Supabase SQL Editor)
-- ==============================================================================

-- 1. Table to store daily 10:30 AM task reminder SMS logs
CREATE TABLE IF NOT EXISTS public."daily_task_reminder_logs" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "sent_date" DATE NOT NULL,
    "created_at" TIMESTAMPTZ DEFAULT NOW(),
    "recipient_name" TEXT NOT NULL,
    "recipient_phone" TEXT,
    "total_tasks" INTEGER DEFAULT 0,
    "checklist_pending" INTEGER DEFAULT 0,
    "checklist_today" INTEGER DEFAULT 0,
    "director_delegation_pending" INTEGER DEFAULT 0,
    "message" TEXT,
    "provider" TEXT DEFAULT 'AiSensy',
    "campaign_name" TEXT,
    "status" TEXT,
    "response" JSONB,
    "error" TEXT,
    CONSTRAINT uq_daily_reminder_date_recipient UNIQUE ("sent_date", "recipient_name")
);

CREATE INDEX IF NOT EXISTS idx_daily_reminder_sent_date
    ON public."daily_task_reminder_logs" ("sent_date" DESC);

ALTER TABLE public."daily_task_reminder_logs" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anon Full Access daily_task_reminder_logs" ON public."daily_task_reminder_logs";
CREATE POLICY "Anon Full Access daily_task_reminder_logs"
    ON public."daily_task_reminder_logs"
    FOR ALL
    TO anon, authenticated
    USING (true)
    WITH CHECK (true);

-- 2. Default Daily Reminder setting row in whatsapp_settings
-- Update product_id to your exact AiSensy campaign name for daily reminders.
INSERT INTO public."whatsapp_settings" ("id", "product_id", "enabled", "template")
VALUES (
    'daily_reminder',
    'daily_task_reminder',
    true,
    E'🔔 DAILY TASK REMINDER\n\n🙋‍♂️ Dear: $(Name)\n🔑 Password: $(Password)\n\n📊 Task Summary:\n⏳ Pending: $(Pending)\n🗓️ Today’s Tasks: $(Today Tasks)\n📋 Director Delegation Pending: $(Director Delegation Pending)\n\n👉 https://checklist-and-delegation-lilac.vercel.app/login\n\nPlease use the above link for all checklist submissions and complete today’s tasks on time.\n\nBest regards,\n🏢 Skyler World.'
)
ON CONFLICT ("id") DO NOTHING;
