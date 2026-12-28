-- 24 Dec 2026: named terms the shop keeps in Settings, to choose on a quote. New column with a default; nothing stored changes.
ALTER TABLE "AppSetting" ADD COLUMN IF NOT EXISTS "quoteTermSets" JSONB NOT NULL DEFAULT '[]';

-- Stone: the order line follows what was really cut.
INSERT INTO "ReasonCode" ("id", "use", "code", "label", "needsNote", "sortOrder", "updatedAt") VALUES
  ('reason-lr04', 'line_reduce', 'LR04', 'Measured less after cutting', false, 40, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

-- Quotes already confirmed keep the terms they print today, when the shop's terms change later.
UPDATE "Quote" q SET "quoteMeta" = jsonb_set(q."quoteMeta", '{confirmedTerms}', to_jsonb(s.terms))
FROM (SELECT btrim("defaultTerms") AS terms FROM "AppSetting" ORDER BY "updatedAt" DESC LIMIT 1) s
WHERE s.terms <> '' AND jsonb_typeof(q."quoteMeta") = 'object' AND q."quoteMeta" ? 'confirmedAt' AND NOT (q."quoteMeta" ? 'confirmedTerms');
