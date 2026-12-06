-- Daily counters for the landing page: how many visits came from each source
-- and how many of them tapped through to WhatsApp. Aggregates only: no IP,
-- no user agent, nothing about a person.
CREATE TABLE IF NOT EXISTS landing_hits (
  day TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('x', 'facebook', 'instagram', 'google', 'other', 'direct')),
  kind TEXT NOT NULL CHECK (kind IN ('visit', 'whatsapp')),
  hits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, source, kind)
);
