import type {
  AskHistoryItem,
  BallRecord,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchSummary,
  OverBucket,
  PredictionRecord,
  User,
} from '../types';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const code = data?.error?.code ?? 'API_ERROR';
    const message = data?.error?.message ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, code, message);
  }

  return data as T;
}

export async function signup(email: string, password: string, name: string) {
  return apiFetch<{ token: string; user: User }>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password, name }),
  });
}

export async function login(email: string, password: string) {
  return apiFetch<{ token: string; user: User }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function fetchMatches() {
  return apiFetch<{ matches: MatchSummary[] }>('/api/matches');
}

export async function fetchMatch(matchId: string) {
  return apiFetch<{ match: MatchSummary }>(`/api/matches/${encodeURIComponent(matchId)}`);
}

export async function fetchBallsSince(matchId: string, since: number) {
  return apiFetch<{ balls: BallRecord[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`,
  );
}

export async function fetchPredictions(matchId: string, token: string) {
  return apiFetch<{ predictions: PredictionRecord[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    {},
    token,
  );
}

export async function submitPrediction(
  matchId: string,
  token: string,
  payload: { innings: 1 | 2; over: number; bucket: OverBucket },
) {
  return apiFetch<{ prediction: PredictionRecord }>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    { method: 'POST', body: JSON.stringify(payload) },
    token,
  );
}

export async function fetchLeaderboard(matchId: string) {
  return apiFetch<{ leaderboard: LeaderboardEntry[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
  );
}

export async function fetchChatHistory(matchId: string) {
  return apiFetch<{ messages: ChatMessage[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
  );
}

export async function postChatMessage(matchId: string, token: string, text: string) {
  return apiFetch<{ message: ChatMessage }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
    { method: 'POST', body: JSON.stringify({ text }) },
    token,
  );
}

export async function askMatch(matchId: string, question: string, token?: string | null) {
  return apiFetch<{ answer: string }>(
    `/api/matches/${encodeURIComponent(matchId)}/ask`,
    { method: 'POST', body: JSON.stringify({ question }) },
    token,
  );
}

export async function fetchAskHistory(matchId: string, token?: string | null) {
  return apiFetch<{ history: AskHistoryItem[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/ask`,
    {},
    token,
  );
}

export async function fetchInningsSummaries(matchId: string) {
  return apiFetch<{ summaries: InningsSummary[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/summaries`,
  );
}

export async function simulateBall(matchId: string, token: string) {
  return apiFetch<{ ball: BallRecord; match: MatchSummary }>(
    `/api/matches/${encodeURIComponent(matchId)}/simulate`,
    { method: 'POST', body: JSON.stringify({}) },
    token,
  );
}
