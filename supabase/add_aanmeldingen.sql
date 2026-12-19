-- ============================================================
-- DODEKA – Aanmeldingen (wie heeft zich voor een match aangemeld)
-- Voer uit in: Supabase > SQL Editor > New query > Run
-- ============================================================

CREATE TABLE IF NOT EXISTS aanmeldingen (
  id         UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  match_id   UUID REFERENCES matches(id)  ON DELETE CASCADE NOT NULL,
  player_id  UUID REFERENCES players(id) ON DELETE CASCADE NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (match_id, player_id)
);

CREATE INDEX IF NOT EXISTS aanmeldingen_match_idx ON aanmeldingen (match_id);

ALTER TABLE aanmeldingen ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "auth_read"   ON aanmeldingen;
DROP POLICY IF EXISTS "admin_write" ON aanmeldingen;

-- Ingelogde gebruikers mogen lezen, enkel admins mogen schrijven
CREATE POLICY "auth_read"   ON aanmeldingen FOR SELECT USING (auth.uid() IS NOT NULL);
CREATE POLICY "admin_write" ON aanmeldingen FOR ALL
  USING      (EXISTS (SELECT 1 FROM admins WHERE user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM admins WHERE user_id = auth.uid()));
