-- Sections of a set's public showcase page the owner has switched off, by id
-- (see SHOWCASE_SECTIONS in lib/setShowcase.ts), e.g. {value_chart,condition}.
-- Empty = show everything.
ALTER TABLE public.sets
  ADD COLUMN IF NOT EXISTS hidden_sections text[] NOT NULL DEFAULT '{}';
