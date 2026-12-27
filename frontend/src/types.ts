export type UserRole = 'fan' | 'admin';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt?: string;
}

export interface MatchSummary {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  batting_team: string;
  bowling_team: string;
  status: 'upcoming' | 'live' | 'completed';
  current_innings: 1 | 2;
  total_runs: number;
  wickets: number;
  legal_balls: number;
  last_seq: number;
  loop_number?: number;
  striker: string;
  non_striker: string;
  bowler: string;
  overs: string;
  runRate: number;
}

export interface BallRecord {
  id: string;
  match_id: string;
  seq: number;
  innings: 1 | 2;
  over_number: number;
  ball_in_over: number;
  striker: string;
  non_striker: string;
  bowler: string;
  batter_runs: number;
  wide_runs: number;
  noball_runs: number;
  bye_runs: number;
  legbye_runs: number;
  penalty_runs: number;
  total_runs: number;
  is_legal: boolean;
  is_wicket: boolean;
  wicket_type: string | null;
  dismissed_batter: string | null;
  commentary_text: string | null;
  commentary_status: 'pending' | 'ready' | 'failed';
  commentary_source: 'none' | 'llm' | 'fallback';
  created_at: string;
}

export type OverBucket = '0-5' | '6-10' | '11+';

export interface PredictionRecord {
  id: string;
  match_id: string;
  user_id: string;
  loop_number?: number;
  innings: 1 | 2;
  over_number: number;
  bucket: OverBucket;
  status: 'open' | 'locked' | 'scored';
  points: number;
  created_at: string;
}

export interface LeaderboardEntry {
  userId: string;
  name: string;
  totalPoints: number;
  exactHits: number;
  predictionsScored: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface AskHistoryItem {
  id: string;
  matchId: string;
  question: string;
  answer: string;
  createdAt: string;
}

export interface InningsSummary {
  id: string;
  matchId: string;
  innings: 1 | 2;
  highlights: string[];
  source: 'llm' | 'fallback';
  createdAt: string;
}
