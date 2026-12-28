ALTER TABLE "expense_invoices"
  ADD COLUMN IF NOT EXISTS "bounding_boxes" jsonb DEFAULT '[]'::jsonb NOT NULL;
