-- Add "Leave" column to the Checklist table
ALTER TABLE public."Checklist"
ADD COLUMN IF NOT EXISTS "Leave" TEXT;

-- Optional index for faster Leave filtering
CREATE INDEX IF NOT EXISTS idx_checklist_leave
ON public."Checklist" ("Leave");
