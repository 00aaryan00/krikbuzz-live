CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  batting_team TEXT NOT NULL,
  bowling_team TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('upcoming', 'live', 'completed')),
  current_innings INT NOT NULL DEFAULT 1 CHECK (current_innings IN (1, 2)),
  total_runs INT NOT NULL DEFAULT 0 CHECK (total_runs >= 0),
  wickets INT NOT NULL DEFAULT 0 CHECK (wickets >= 0 AND wickets <= 10),
  legal_balls INT NOT NULL DEFAULT 0 CHECK (legal_balls >= 0),
  last_seq INT NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  striker TEXT NOT NULL DEFAULT 'R. Sharma',
  non_striker TEXT NOT NULL DEFAULT 'V. Kohli',
  bowler TEXT NOT NULL DEFAULT 'M. Starc',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS balls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq INT NOT NULL CHECK (seq >= 1),
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_number INT NOT NULL CHECK (over_number >= 1),
  ball_in_over INT NOT NULL CHECK (ball_in_over >= 1),
  striker TEXT NOT NULL,
  non_striker TEXT NOT NULL,
  bowler TEXT NOT NULL,
  batter_runs INT NOT NULL DEFAULT 0 CHECK (batter_runs >= 0),
  wide_runs INT NOT NULL DEFAULT 0 CHECK (wide_runs >= 0),
  noball_runs INT NOT NULL DEFAULT 0 CHECK (noball_runs >= 0),
  bye_runs INT NOT NULL DEFAULT 0 CHECK (bye_runs >= 0),
  legbye_runs INT NOT NULL DEFAULT 0 CHECK (legbye_runs >= 0),
  penalty_runs INT NOT NULL DEFAULT 0 CHECK (penalty_runs >= 0),
  total_runs INT NOT NULL DEFAULT 0 CHECK (total_runs >= 0),
  is_legal BOOLEAN NOT NULL,
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type TEXT,
  dismissed_batter TEXT,
  commentary_text TEXT,
  commentary_status TEXT NOT NULL DEFAULT 'pending' CHECK (commentary_status IN ('pending', 'ready', 'failed')),
  commentary_source TEXT NOT NULL DEFAULT 'none' CHECK (commentary_source IN ('none', 'llm', 'fallback')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_innings_over
  ON balls (match_id, innings, over_number);

CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_number INT NOT NULL CHECK (over_number >= 1),
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked', 'scored')),
  points INT NOT NULL DEFAULT 0 CHECK (points >= 0),
  locked_at TIMESTAMPTZ,
  scored_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, user_id, innings, over_number)
);

CREATE INDEX IF NOT EXISTS idx_predictions_match_over
  ON predictions (match_id, innings, over_number, status);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  moderation_status TEXT NOT NULL DEFAULT 'approved' CHECK (moderation_status IN ('approved', 'blocked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_match_created
  ON chat_messages (match_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_user_created
  ON chat_messages (user_id, created_at DESC);
