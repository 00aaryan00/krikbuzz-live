import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ApiError,
  askMatch,
  fetchAskHistory,
  fetchBallsSince,
  fetchChatHistory,
  fetchInningsSummaries,
  fetchLeaderboard,
  fetchMatch,
  fetchPredictions,
  postChatMessage,
  simulateBall,
  submitPrediction,
} from './api/client';
import { AuthModal } from './components/AuthModal';
import { PlayerAvatar } from './components/PlayerAvatar';
import { useMatchSocket } from './hooks/useMatchSocket';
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
} from './types';

const MATCH_ID = 'demo';
const STORAGE_TOKEN_KEY = 'krikbuzz_token';
const STORAGE_USER_KEY = 'krikbuzz_user';

type ActiveTab = 'feed' | 'predict' | 'chat' | 'ask';

function formatBallOutcome(ball: BallRecord): { label: string; cls: string } {
  if (ball.is_wicket) return { label: 'W', cls: 'wicket' };
  if (ball.wide_runs > 0) return { label: `${ball.total_runs}WD`, cls: '' };
  if (ball.noball_runs > 0) return { label: `${ball.total_runs}NB`, cls: '' };
  if (ball.batter_runs === 6) return { label: '6', cls: 'six' };
  if (ball.batter_runs === 4) return { label: '4', cls: 'four' };
  return { label: String(ball.total_runs), cls: '' };
}

export function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(STORAGE_TOKEN_KEY));
  const [user, setUser] = useState<User | null>(() => {
    const raw = localStorage.getItem(STORAGE_USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  });
  const [showAuth, setShowAuth] = useState(false);
  const [tab, setTab] = useState<ActiveTab>('feed');

  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [balls, setBalls] = useState<BallRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predOver, setPredOver] = useState(1);
  const [predError, setPredError] = useState<string | null>(null);
  const [predBusy, setPredBusy] = useState(false);

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatText, setChatText] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatBusy, setChatBusy] = useState(false);

  const [askQuestion, setAskQuestion] = useState('');
  const [askHistory, setAskHistory] = useState<AskHistoryItem[]>([]);
  const [askError, setAskError] = useState<string | null>(null);
  const [askBusy, setAskBusy] = useState(false);
  const [listening, setListening] = useState(false);

  const [inningsSummaries, setInningsSummaries] = useState<InningsSummary[]>([]);
  const [wicketAlerts, setWicketAlerts] = useState(false);

  const [feedInningsFilter, setFeedInningsFilter] = useState<'all' | 1 | 2>('all');
  const [feedOverFilter, setFeedOverFilter] = useState<'all' | number>('all');
  const [feedTypeFilter, setFeedTypeFilter] = useState<'all' | 'wickets' | 'sixes' | 'fours'>('all');
  const [sideTab, setSideTab] = useState<'chat' | 'ask'>('chat');

  const [ballFlash, setBallFlash] = useState<{
    key: number;
    kind: 'four' | 'six' | 'wicket' | 'run';
    label: string;
  } | null>(null);
  const [swingActive, setSwingActive] = useState(false);

  const overStripRef = useRef<HTMLDivElement | null>(null);

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [matchRes, ballsRes, lbRes, chatRes, sumRes] = await Promise.all([
        fetchMatch(MATCH_ID),
        fetchBallsSince(MATCH_ID, 0),
        fetchLeaderboard(MATCH_ID),
        fetchChatHistory(MATCH_ID),
        fetchInningsSummaries(MATCH_ID),
      ]);
      setMatch(matchRes.match);
      setBalls(ballsRes.balls);
      setLeaderboard(lbRes.leaderboard);
      setChatMessages(chatRes.messages);
      setInningsSummaries(sumRes.summaries);
      setChatMessages(chatRes.messages);
      const nextOver = Math.floor(matchRes.match.legal_balls / 6) + 2;
      setPredOver(nextOver);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load match data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  useEffect(() => {
    const el = overStripRef.current;
    if (el) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [balls.length, match?.legal_balls]);

  useEffect(() => {
    if (!token) {
      setPredictions([]);
      setAskHistory([]);
      return;
    }
    fetchPredictions(MATCH_ID, token)
      .then((res) => setPredictions(res.predictions))
      .catch(() => {});
    fetchAskHistory(MATCH_ID, token)
      .then((res) => setAskHistory(res.history))
      .catch(() => {});
  }, [token]);

  const showWicketNotification = useCallback(async (title: string, body: string) => {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification(title, {
          body,
          icon: '/icon.svg',
          badge: '/icon.svg',
          tag: 'krikbuzz-wicket',
        });
        return;
      }
    } catch {
      // Fallback to Notification constructor on desktop if SW is unavailable
    }
    try {
      new Notification(title, { body, icon: '/icon.svg' });
    } catch {
      // Ignore if browser blocks Notification constructor
    }
  }, []);

  const handleBall = useCallback(
    (ball: BallRecord, updatedMatch?: MatchSummary) => {
      const isNewMatchLoop = Boolean(
        updatedMatch &&
          match &&
          (updatedMatch.current_innings < match.current_innings ||
            (updatedMatch.current_innings === match.current_innings &&
              updatedMatch.legal_balls < match.legal_balls)),
      );

      if (isNewMatchLoop) {
        setBalls([ball]);
        setInningsSummaries([]);
        setPredOver(2);
        setPredError(null);
        setFeedInningsFilter('all');
        setFeedOverFilter('all');
      } else {
        setBalls((prev) => {
          if (prev.some((b) => b.seq === ball.seq)) return prev;
          return [...prev, ball];
        });
      }

      if (ball.is_wicket) {
        setBallFlash({ key: ball.seq, kind: 'wicket', label: 'WICKET!' });
        if (wicketAlerts) {
          void showWicketNotification(
            `WICKET! ${ball.dismissed_batter ?? ball.striker}`,
            `Over ${ball.over_number - 1}.${ball.ball_in_over} • Bowled by ${ball.bowler} (${ball.wicket_type ?? 'out'})`,
          );
        }
      } else if (ball.batter_runs === 6) {
        setBallFlash({ key: ball.seq, kind: 'six', label: 'SIX! +6' });
      } else if (ball.batter_runs === 4) {
        setBallFlash({ key: ball.seq, kind: 'four', label: 'FOUR! +4' });
      } else if (ball.total_runs > 0) {
        setBallFlash({ key: ball.seq, kind: 'run', label: `+${ball.total_runs} RUN${ball.total_runs > 1 ? 'S' : ''}` });
      } else {
        setBallFlash({ key: ball.seq, kind: 'run', label: 'DOT BALL' });
      }
      setSwingActive(false);
      requestAnimationFrame(() => setSwingActive(true));

      if (updatedMatch) {
        setMatch(updatedMatch);
      } else {
        fetchMatch(MATCH_ID)
          .then((res) => setMatch(res.match))
          .catch(() => {});
      }
      if (!isNewMatchLoop && ball.is_legal && ball.ball_in_over === 6) {
        fetchLeaderboard(MATCH_ID)
          .then((res) => setLeaderboard(res.leaderboard))
          .catch(() => {});
        if (token) {
          fetchPredictions(MATCH_ID, token)
            .then((res) => setPredictions(res.predictions))
            .catch(() => {});
        }
      }
    },
    [token, match, wicketAlerts, showWicketNotification],
  );

  const handleReconciledBalls = useCallback((reconciled: BallRecord[]) => {
    setBalls((prev) => {
      const existingSeq = new Set(prev.map((b) => b.seq));
      const merged = [...prev, ...reconciled.filter((b) => !existingSeq.has(b.seq))];
      merged.sort((a, b) => a.seq - b.seq);
      return merged;
    });
    fetchMatch(MATCH_ID)
      .then((res) => setMatch(res.match))
      .catch(() => {});
  }, []);

  const handleCommentary = useCallback(
    (update: {
      ballId: string;
      seq: number;
      commentaryText: string;
      commentaryStatus: 'ready' | 'failed';
      commentarySource: 'llm' | 'fallback';
    }) => {
      setBalls((prev) =>
        prev.map((b) =>
          b.id === update.ballId || b.seq === update.seq
            ? {
                ...b,
                commentary_text: update.commentaryText,
                commentary_status: update.commentaryStatus,
                commentary_source: update.commentarySource,
              }
            : b,
        ),
      );
    },
    [],
  );

  const handleChat = useCallback((msg: ChatMessage) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg].slice(-60);
    });
  }, []);

  const handleInningsSummary = useCallback((summary: InningsSummary) => {
    setInningsSummaries((prev) => {
      const rest = prev.filter((s) => s.innings !== summary.innings);
      return [...rest, summary].sort((a, b) => a.innings - b.innings);
    });
  }, []);

  const { status: wsStatus } = useMatchSocket({
    matchId: MATCH_ID,
    initialLastSeq: match?.last_seq ?? 0,
    onBall: handleBall,
    onCommentary: handleCommentary,
    onChat: handleChat,
    onInningsSummary: handleInningsSummary,
    onReconciledBalls: handleReconciledBalls,
  });

  const handleAuthSuccess = (newToken: string, newUser: User) => {
    localStorage.setItem(STORAGE_TOKEN_KEY, newToken);
    localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
    setShowAuth(false);
  };

  const handleLogout = () => {
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    localStorage.removeItem(STORAGE_USER_KEY);
    setToken(null);
    setUser(null);
  };

  const handlePredict = async (bucket: OverBucket) => {
    if (!token) {
      setShowAuth(true);
      return;
    }
    setPredError(null);
    setPredBusy(true);
    try {
      const res = await submitPrediction(MATCH_ID, token, {
        innings: currentInnings,
        over: effectivePredOver,
        bucket,
      });
      setPredictions((prev) => [res.prediction, ...prev]);
    } catch (err) {
      setPredError(err instanceof ApiError ? err.message : 'Prediction failed');
    } finally {
      setPredBusy(false);
    }
  };

  const handleSendChat = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) {
      setShowAuth(true);
      return;
    }
    if (!chatText.trim()) return;
    setChatError(null);
    setChatBusy(true);
    try {
      const res = await postChatMessage(MATCH_ID, token, chatText);
      handleChat(res.message);
      setChatText('');
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not send message');
    } finally {
      setChatBusy(false);
    }
  };

  const handleAsk = async (e: FormEvent, preset?: string) => {
    e.preventDefault();
    const q = (preset ?? askQuestion).trim();
    if (!q) return;
    setAskError(null);
    setAskBusy(true);
    try {
      const res = await askMatch(MATCH_ID, q, token);
      setAskHistory((prev) => [
        ...prev,
        {
          id: `${Date.now()}`,
          matchId: MATCH_ID,
          question: q,
          answer: res.answer,
          createdAt: new Date().toISOString(),
        },
      ]);
      setAskQuestion('');
    } catch (err) {
      setAskError(err instanceof ApiError ? err.message : 'Could not get answer');
    } finally {
      setAskBusy(false);
    }
  };

  const handleToggleWicketAlerts = async () => {
    if (wicketAlerts) {
      setWicketAlerts(false);
      return;
    }
    if (typeof Notification === 'undefined') {
      setLoadError('Browser notifications are not supported on this device');
      return;
    }
    if (Notification.permission === 'granted') {
      setWicketAlerts(true);
      void showWicketNotification('Wicket Alerts Enabled', 'You will get live notifications whenever a wicket falls.');
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      setWicketAlerts(true);
      void showWicketNotification('Wicket Alerts Enabled', 'You will get live notifications whenever a wicket falls.');
    }
  };

  const handleVoiceAsk = () => {
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
      };
    };
    const SpeechRec = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!SpeechRec) {
      setAskError('Voice recognition is not supported in this browser.');
      return;
    }
    setAskError(null);
    setListening(true);
    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) {
        setAskQuestion(transcript);
        void (async () => {
          setAskBusy(true);
          try {
            const res = await askMatch(MATCH_ID, transcript, token);
            setAskHistory((prev) => [
              ...prev,
              {
                id: `${Date.now()}`,
                matchId: MATCH_ID,
                question: transcript,
                answer: res.answer,
                createdAt: new Date().toISOString(),
              },
            ]);
            setAskQuestion('');
          } catch (err) {
            setAskError(err instanceof ApiError ? err.message : 'Could not get answer');
          } finally {
            setAskBusy(false);
          }
        })();
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  const handleAdminSimulate = async () => {
    if (!token) return;
    try {
      await simulateBall(MATCH_ID, token);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Simulate failed');
    }
  };

  const statusPillClass =
    wsStatus === 'live'
      ? 'pill pill-live'
      : wsStatus === 'offline'
        ? 'pill pill-offline'
        : 'pill pill-reconnecting';

  const MAX_OVERS = 20;
  const currentOver = match ? Math.min(MAX_OVERS, Math.floor(match.legal_balls / 6) + 1) : 1;
  const currentInnings = match?.current_innings ?? 1;
  const isMatchCompleted = match?.status === 'completed';
  const currentOverStarted = Boolean(
    match &&
      (match.legal_balls >= MAX_OVERS * 6 ||
        match.legal_balls % 6 > 0 ||
        balls.some((b) => b.innings === currentInnings && b.over_number === currentOver)),
  );
  const effectivePredOver = Math.min(MAX_OVERS, Math.max(predOver, currentOver));
  const selectableOvers = Array.from(
    { length: Math.max(1, MAX_OVERS - currentOver + 1) },
    (_, idx) => currentOver + idx,
  );
  const currentLoop = match?.loop_number ?? 1;
  const existingPredForOver = predictions.find(
    (p) =>
      (p.loop_number ?? 1) === currentLoop &&
      p.innings === currentInnings &&
      p.over_number === effectivePredOver,
  );
  const isTargetOverLocked =
    isMatchCompleted ||
    (effectivePredOver === currentOver && currentOverStarted) ||
    Boolean(existingPredForOver);

  const thisOverBalls = balls.filter(
    (b) => b.innings === currentInnings && b.over_number === currentOver,
  );

  // CREX-style live batter & bowler stats derived from persisted innings balls
  const currentInningsBalls = balls.filter((b) => b.innings === currentInnings);
  const getBatterStats = (name: string) => {
    let runs = 0;
    let faced = 0;
    let fours = 0;
    let sixes = 0;
    for (const b of currentInningsBalls) {
      if (b.striker === name) {
        runs += b.batter_runs;
        if (b.wide_runs === 0) faced += 1;
        if (b.batter_runs === 4) fours += 1;
        if (b.batter_runs === 6) sixes += 1;
      }
    }
    return { runs, faced, fours, sixes };
  };

  const getBowlerStats = (name: string) => {
    let runsConceded = 0;
    let legal = 0;
    let wickets = 0;
    for (const b of currentInningsBalls) {
      if (b.bowler === name) {
        runsConceded += b.total_runs - b.bye_runs - b.legbye_runs - b.penalty_runs;
        if (b.is_legal) legal += 1;
        if (b.is_wicket) wickets += 1;
      }
    }
    return {
      wickets,
      runsConceded,
      overs: `${Math.floor(legal / 6)}.${legal % 6}`,
    };
  };

  const strikerStats = match ? getBatterStats(match.striker) : null;
  const nonStrikerStats = match ? getBatterStats(match.non_striker) : null;
  const bowlerStats = match ? getBowlerStats(match.bowler) : null;

  const innings1Total =
    currentInnings === 2
      ? balls.filter((b) => b.innings === 1).reduce((sum, b) => sum + b.total_runs, 0)
      : null;
  const targetRuns = innings1Total !== null ? innings1Total + 1 : null;
  const runsNeeded =
    targetRuns !== null && match ? Math.max(0, targetRuns - match.total_runs) : null;
  const ballsRemaining = match ? Math.max(0, MAX_OVERS * 6 - match.legal_balls) : 0;

  const availableOversInFeed = Array.from(
    new Set(
      balls
        .filter((b) => feedInningsFilter === 'all' || b.innings === feedInningsFilter)
        .map((b) => b.over_number),
    ),
  ).sort((a, b) => b - a);

  const filteredFeedBalls = balls
    .filter((b) => (feedInningsFilter === 'all' ? true : b.innings === feedInningsFilter))
    .filter((b) => (feedOverFilter === 'all' ? true : b.over_number === feedOverFilter))
    .filter((b) => {
      if (feedTypeFilter === 'wickets') return b.is_wicket;
      if (feedTypeFilter === 'sixes') return b.batter_runs === 6;
      if (feedTypeFilter === 'fours') return b.batter_runs === 4;
      return true;
    });

  // CREX-style Partnership & Last Wicket
  let lastWicketIdx = -1;
  for (let i = currentInningsBalls.length - 1; i >= 0; i--) {
    if (currentInningsBalls[i].is_wicket) {
      lastWicketIdx = i;
      break;
    }
  }
  const lastWicketBall = lastWicketIdx >= 0 ? currentInningsBalls[lastWicketIdx] : null;
  const lastWicketStats = lastWicketBall?.dismissed_batter
    ? getBatterStats(lastWicketBall.dismissed_batter)
    : null;
  const partnershipBalls = currentInningsBalls.slice(lastWicketIdx + 1);
  const partnershipRuns = partnershipBalls.reduce((sum, b) => sum + b.total_runs, 0);
  const partnershipLegalBalls = partnershipBalls.filter((b) => b.is_legal).length;

  // CREX-style Over-by-Over Strip (previous over + current over)
  const recentOvers = [currentOver - 1, currentOver]
    .filter((ov) => ov >= 1)
    .map((ov) => {
      const ovBalls = currentInningsBalls.filter((b) => b.over_number === ov);
      const ovRuns = ovBalls.reduce((sum, b) => sum + b.total_runs, 0);
      return { overNumber: ov, balls: ovBalls, totalRuns: ovRuns };
    })
    .filter((g) => g.balls.length > 0 || g.overNumber === currentOver);

  // Simple live momentum bar derived from run rate & wickets
  const battingMomentumPct = match
    ? Math.min(85, Math.max(15, Math.round(50 + (match.runRate - 7.5) * 4 - match.wickets * 3)))
    : 50;
  const bowlingMomentumPct = 100 - battingMomentumPct;

  const visibleSummaries = inningsSummaries.filter((s) => {
    if (!match) return false;
    if (s.innings === 1) return match.current_innings === 2 || match.status === 'completed';
    if (s.innings === 2) return match.status === 'completed';
    return false;
  });

  const scoreboardFlashClass =
    ballFlash && (ballFlash.kind === 'four' || ballFlash.kind === 'six' || ballFlash.kind === 'wicket')
      ? `flash-${ballFlash.kind}`
      : '';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="10" fill="#059669" />
              <circle cx="12" cy="12" r="6.5" fill="#dc2626" stroke="#ffffff" strokeWidth="1.2" />
              <path d="M9.2 8.2C11 11 11 13 9.2 15.8" stroke="#fecaca" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </div>
          <div>
            <h1>Krikbuzz</h1>
            <span className="brand-sub">Match Centre</span>
          </div>
          <span className={statusPillClass} aria-live="polite">
            <span className="live-dot" aria-hidden="true" />
            {wsStatus}
          </span>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="btn-ghost-light"
            onClick={handleToggleWicketAlerts}
            title="Toggle browser notifications for wickets"
          >
            {wicketAlerts ? '🔔 Alerts On' : '🔕 Alerts'}
          </button>
          {user?.role === 'admin' && (
            <button type="button" className="btn-primary btn-sm" onClick={handleAdminSimulate}>
              + Simulate
            </button>
          )}
          {user ? (
            <div className="user-pill">
              <span className="user-initial" aria-hidden="true">
                {user.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="user-name">{user.name}</span>
              <span className="user-role">{user.role}</span>
              <button type="button" className="btn-ghost-light" onClick={handleLogout}>
                Sign out
              </button>
            </div>
          ) : (
            <button type="button" className="btn-primary" onClick={() => setShowAuth(true)}>
              Sign in / Join
            </button>
          )}
        </div>
      </header>

      <main>
        {loadError && (
          <div className="error-banner" role="alert">
            <span>{loadError}</span>
            <button type="button" onClick={loadInitialData}>
              Retry
            </button>
          </div>
        )}

        {loading || !match ? (
          <div className="skeleton" style={{ marginTop: 14 }} aria-label="Loading scoreboard" />
        ) : (
          <section className={`scoreboard ${scoreboardFlashClass}`} aria-label="Live Scoreboard">
            <div className="score-header">
              <span>{match.title}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {ballFlash && (
                  <span key={ballFlash.key} className={`event-banner ${ballFlash.kind}`}>
                    {ballFlash.label}
                  </span>
                )}
                <span>
                  Innings {match.current_innings} • {match.status.toUpperCase()}
                </span>
              </div>
            </div>

            <div className="score-main">
              <div>
                <span className="score-figure">
                  {match.batting_team} {match.total_runs}/{match.wickets}
                </span>
                <span className="score-overs">({match.overs} ov)</span>
              </div>

              <div
                className={`pitch-stage ${swingActive && ballFlash ? `animate-${ballFlash.kind}` : ''}`}
                onAnimationEnd={() => setSwingActive(false)}
                aria-hidden="true"
              >
                <svg width="124" height="46" viewBox="0 0 124 46" fill="none">
                  {/* Subtle pitch line */}
                  <line x1="12" y1="41" x2="112" y2="41" stroke="rgba(148,163,184,0.22)" strokeWidth="1.5" strokeLinecap="round" />
                  {/* Stumps */}
                  <g className="stage-stumps">
                    <line x1="18" y1="18" x2="18" y2="40" stroke="#cbd5e1" strokeWidth="1.6" strokeLinecap="round" />
                    <line x1="22" y1="18" x2="22" y2="40" stroke="#cbd5e1" strokeWidth="1.6" strokeLinecap="round" />
                    <line x1="26" y1="18" x2="26" y2="40" stroke="#cbd5e1" strokeWidth="1.6" strokeLinecap="round" />
                    <line x1="17" y1="17.5" x2="27" y2="17.5" stroke="#fbbf24" strokeWidth="1.5" strokeLinecap="round" />
                  </g>
                  {/* Willow cricket bat */}
                  <g className="stage-bat">
                    <rect x="40" y="3" width="5" height="13" rx="2" fill="#10b981" />
                    <rect x="37" y="16" width="11" height="23" rx="3.5" fill="#e5b97a" stroke="#b47b38" strokeWidth="1.2" />
                  </g>
                  {/* Red leather cricket ball with seam */}
                  <g className="stage-ball">
                    <circle cx="76" cy="26" r="8" fill="#dc2626" stroke="#991b1b" strokeWidth="1.2" />
                    <path d="M71.5 21.5C74 25 74 27 71.5 30.5" stroke="#fecaca" strokeWidth="1.4" strokeLinecap="round" />
                  </g>
                </svg>
              </div>

              <div className="score-meta">
                <span>
                  vs <strong>{match.bowling_team}</strong>
                </span>
                <span>
                  RR <strong>{match.runRate.toFixed(2)}</strong>
                </span>
              </div>
            </div>

            <div className="crease-strip">
              <div className="player-card striker-active">
                <PlayerAvatar name={match.striker} team={match.batting_team} role="batter" />
                <div>
                  <span className="crease-label">Striker (Batting)</span>
                  <strong>{match.striker} *</strong>
                  {strikerStats && (
                    <span className="crease-stat">
                      {strikerStats.runs} ({strikerStats.faced}) • {strikerStats.fours}x4 {strikerStats.sixes}x6
                    </span>
                  )}
                </div>
              </div>
              <div className="player-card">
                <PlayerAvatar name={match.non_striker} team={match.batting_team} role="batter" />
                <div>
                  <span className="crease-label">Non-Striker</span>
                  <strong>{match.non_striker}</strong>
                  {nonStrikerStats && (
                    <span className="crease-stat">
                      {nonStrikerStats.runs} ({nonStrikerStats.faced})
                    </span>
                  )}
                </div>
              </div>
              <div className="player-card">
                <PlayerAvatar name={match.bowler} team={match.bowling_team} role="bowler" />
                <div>
                  <span className="crease-label">Bowler</span>
                  <strong>{match.bowler}</strong>
                  {bowlerStats && (
                    <span className="crease-stat">
                      {bowlerStats.wickets}-{bowlerStats.runsConceded} ({bowlerStats.overs} ov)
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="partnership-bar">
              <span>
                <strong>P&apos;ship:</strong> {partnershipRuns} ({partnershipLegalBalls})
              </span>
              {lastWicketBall && (
                <span>
                  <strong>Last Wkt:</strong> {lastWicketBall.dismissed_batter ?? lastWicketBall.striker}{' '}
                  {lastWicketStats ? `${lastWicketStats.runs}(${lastWicketStats.faced})` : ''}
                </span>
              )}
            </div>

            {targetRuns !== null && runsNeeded !== null && (
              <div className="target-bar">
                <span>
                  Target: <strong>{targetRuns}</strong>
                </span>
                <span>
                  Need <strong>{runsNeeded}</strong> runs in <strong>{ballsRemaining}</strong> balls
                </span>
              </div>
            )}

            <div ref={overStripRef} className="this-over-strip" aria-label="Recent overs timeline">
              {recentOvers.map((ov) => (
                <div key={ov.overNumber} className="over-group">
                  <span className="this-over-label">Over {ov.overNumber}</span>
                  {ov.balls.length === 0 ? (
                    <span className="muted" style={{ fontSize: '0.76rem' }}>
                      ...
                    </span>
                  ) : (
                    ov.balls.map((b, idx) => {
                      const badge = formatBallOutcome(b);
                      const isLatest =
                        ov.overNumber === currentOver && idx === ov.balls.length - 1;
                      return (
                        <span
                          key={b.id}
                          className={`over-chip ${badge.cls} ${isLatest ? 'latest' : ''}`}
                        >
                          {badge.label}
                        </span>
                      );
                    })
                  )}
                  <span className="over-total">= {ov.totalRuns}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        <nav className="tabs mobile-only-tabs" aria-label="Match Centre Sections">
          <button
            type="button"
            className={`tab-btn ${tab === 'feed' ? 'active' : ''}`}
            onClick={() => setTab('feed')}
          >
            Commentary
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'predict' ? 'active' : ''}`}
            onClick={() => setTab('predict')}
          >
            Predict
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'chat' ? 'active' : ''}`}
            onClick={() => setTab('chat')}
          >
            Chat
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'ask' ? 'active' : ''}`}
            onClick={() => setTab('ask')}
          >
            Ask Match
          </button>
        </nav>

        <div className="crex-grid">
          <div className={`crex-main ${tab !== 'feed' ? 'mobile-hide' : ''}`}>
            {visibleSummaries.length > 0 && (
              <section className="panel" style={{ marginBottom: 12 }} aria-label="AI Innings Summary">
                <h2 style={{ margin: '0 0 8px', fontSize: '0.98rem' }}>Innings Highlights</h2>
                {visibleSummaries.map((s) => (
                  <div key={s.id} className="info-box" style={{ marginTop: 6 }}>
                    <div className="panel-head-row" style={{ marginBottom: 4 }}>
                      <strong>Innings {s.innings} Summary</strong>
                    </div>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.84rem' }}>
                      {s.highlights.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </section>
            )}
            <section className="panel" aria-label="Commentary feed">
              <div className="panel-head-row">
                <h2 style={{ margin: 0, fontSize: '1rem' }}>Commentary</h2>
                <div className="filter-pills">
                  {(
                    [
                      ['all', 'All'],
                      ['wickets', 'W'],
                      ['sixes', '6s'],
                      ['fours', '4s'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`filter-pill ${feedTypeFilter === key ? 'active' : ''}`}
                      onClick={() => setFeedTypeFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`filter-pill ${feedInningsFilter === 1 ? 'active' : ''}`}
                    onClick={() => {
                      setFeedInningsFilter((prev) => (prev === 1 ? 'all' : 1));
                      setFeedOverFilter('all');
                    }}
                  >
                    Inn 1
                  </button>
                  {balls.some((b) => b.innings === 2) && (
                    <button
                      type="button"
                      className={`filter-pill ${feedInningsFilter === 2 ? 'active' : ''}`}
                      onClick={() => {
                        setFeedInningsFilter((prev) => (prev === 2 ? 'all' : 2));
                        setFeedOverFilter('all');
                      }}
                    >
                      Inn 2
                    </button>
                  )}
                  <select
                    aria-label="Filter by over"
                    className="filter-select"
                    value={feedOverFilter}
                    onChange={(e) =>
                      setFeedOverFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
                    }
                  >
                    <option value="all">All Overs</option>
                    {availableOversInFeed.map((ov) => (
                      <option key={ov} value={ov}>
                        Over {ov}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {filteredFeedBalls.length === 0 ? (
                <p className="muted" style={{ marginTop: 12 }}>
                  {balls.length === 0 ? 'Waiting for the first delivery...' : 'No balls match this filter.'}
                </p>
              ) : (
                <div className="ball-list" style={{ marginTop: 10 }}>
                  {[...filteredFeedBalls].reverse().map((ball) => {
                    const badge = formatBallOutcome(ball);
                    return (
                      <article key={ball.id} className="ball-item">
                        <div className={`ball-badge ${badge.cls}`}>{badge.label}</div>
                        <div>
                          <div className="ball-top">
                            <span>
                              {feedInningsFilter === 'all' ? `Inn ${ball.innings} • ` : ''}
                              {ball.over_number - 1}.{ball.ball_in_over} • {ball.bowler} to{' '}
                              {ball.striker}
                            </span>
                          </div>
                          <p className="ball-comm">
                            {ball.commentary_text ??
                              `${ball.bowler} to ${ball.striker}, ${ball.total_runs} run(s).`}
                          </p>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          <aside className={`crex-sidebar ${tab === 'feed' ? 'mobile-hide' : ''}`}>
            {match && (
              <section className="panel sidebar-card" aria-label="Live Momentum">
                <div className="panel-head-row" style={{ marginBottom: 8 }}>
                  <h2 style={{ margin: 0, fontSize: '0.95rem' }}>Live Momentum</h2>
                  <span className="muted" style={{ fontSize: '0.76rem' }}>
                    Innings {match.current_innings}
                  </span>
                </div>
                <div className="prob-bar">
                  <div className="prob-bat" style={{ width: `${battingMomentumPct}%` }} />
                  <div className="prob-bowl" style={{ width: `${bowlingMomentumPct}%` }} />
                </div>
                <div className="prob-labels">
                  <span>
                    {match.batting_team} {battingMomentumPct}%
                  </span>
                  <span>
                    {match.bowling_team} {bowlingMomentumPct}%
                  </span>
                </div>
              </section>
            )}

            <section
              className={`panel sidebar-card ${tab !== 'predict' ? 'mobile-hide-card' : ''}`}
              aria-label="Over predictions and leaderboard"
            >
              <h2 style={{ margin: '0 0 4px', fontSize: '0.95rem' }}>Predict Runs in Over</h2>
              <p className="muted" style={{ margin: 0, fontSize: '0.78rem' }}>
                10 pts exact • 3 pts adjacent • Live over: {currentOver}
              </p>

              <div className="field" style={{ marginTop: 8 }}>
                <label htmlFor="pred-over-input">Select Over (Current &amp; Upcoming)</label>
                <select
                  id="pred-over-input"
                  value={effectivePredOver}
                  onChange={(e) => {
                    setPredOver(Number(e.target.value));
                    setPredError(null);
                  }}
                >
                  {selectableOvers.map((overNum) => {
                    const isCurrentLocked = overNum === currentOver && currentOverStarted;
                    const alreadyPicked = predictions.find(
                      (p) => p.innings === currentInnings && p.over_number === overNum,
                    );
                    const tag = isCurrentLocked
                      ? 'Live — 🔒'
                      : alreadyPicked
                        ? `Predicted (${alreadyPicked.bucket})`
                        : 'Open';
                    return (
                      <option key={overNum} value={overNum}>
                        Over {overNum} ({tag})
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="bucket-grid">
                {(['0-5', '6-10', '11+'] as OverBucket[]).map((bucket) => {
                  const isPicked = existingPredForOver?.bucket === bucket;
                  return (
                    <button
                      key={bucket}
                      type="button"
                      disabled={predBusy || isTargetOverLocked}
                      className={isPicked ? 'btn-primary' : ''}
                      aria-label={isTargetOverLocked ? `Locked: ${bucket} runs` : `${bucket} runs`}
                      onClick={() => handlePredict(bucket)}
                    >
                      {isTargetOverLocked ? `🔒 ${bucket}` : bucket}
                    </button>
                  );
                })}
              </div>

              {predError && (
                <div className="error-banner" role="alert">
                  <span>{predError}</span>
                </div>
              )}

              <h3 style={{ margin: '10px 0 4px', fontSize: '0.85rem' }}>Your Predictions</h3>
              {!user ? (
                <p className="muted" style={{ fontSize: '0.8rem' }}>
                  Sign in to submit predictions.
                </p>
              ) : predictions.length === 0 ? (
                <p className="muted" style={{ fontSize: '0.8rem' }}>
                  No predictions yet.
                </p>
              ) : (
                <div style={{ maxHeight: 160, overflowY: 'auto' }}>
                  {predictions.map((p) => (
                    <div key={p.id} className="list-row">
                      <span>
                        Inn {p.innings} Ov {p.over_number} → <strong>{p.bucket}</strong>
                      </span>
                      <span>
                        {p.status} {p.status === 'scored' ? `(+${p.points})` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <h3 style={{ margin: '12px 0 4px', fontSize: '0.85rem' }}>Leaderboard</h3>
              {leaderboard.length === 0 ? (
                <p className="muted" style={{ fontSize: '0.8rem' }}>
                  No scored overs yet.
                </p>
              ) : (
                leaderboard.slice(0, 5).map((entry, idx) => (
                  <div key={entry.userId} className="list-row">
                    <span>
                      #{idx + 1} <strong>{entry.name}</strong>
                    </span>
                    <span>
                      {entry.totalPoints} pts ({entry.exactHits} exact)
                    </span>
                  </div>
                ))
              )}
            </section>

            <section
              className={`panel sidebar-card ${tab !== 'chat' && tab !== 'ask' ? 'mobile-hide-card' : ''}`}
              aria-label="Chat and Ask Match"
            >
              <div className="side-switch desktop-only-switch">
                <button
                  type="button"
                  className={`filter-pill ${tab === 'chat' || (tab !== 'ask' && sideTab === 'chat') ? 'active' : ''}`}
                  onClick={() => {
                    setSideTab('chat');
                    if (tab === 'ask') setTab('chat');
                  }}
                >
                  Chat ({chatMessages.length})
                </button>
                <button
                  type="button"
                  className={`filter-pill ${tab === 'ask' || (tab !== 'chat' && sideTab === 'ask') ? 'active' : ''}`}
                  onClick={() => {
                    setSideTab('ask');
                    if (tab === 'chat') setTab('ask');
                  }}
                >
                  Ask Match ({askHistory.length})
                </button>
              </div>

              {(tab === 'chat' || (tab !== 'ask' && sideTab === 'chat')) && (
                <div>
                  <div style={{ maxHeight: 220, overflowY: 'auto', marginTop: 8 }}>
                    {chatMessages.length === 0 ? (
                      <p className="muted" style={{ fontSize: '0.8rem' }}>
                        No messages yet. Say hello!
                      </p>
                    ) : (
                      chatMessages.map((m) => (
                        <div key={m.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                          <span>
                            <strong>{m.userName}:</strong> {m.text}
                          </span>
                        </div>
                      ))
                    )}
                  </div>

                  {chatError && (
                    <div className="error-banner" role="alert">
                      <span>{chatError}</span>
                    </div>
                  )}

                  <form className="form-row" onSubmit={handleSendChat}>
                    <label htmlFor="chat-input" className="muted" style={{ display: 'none' }}>
                      Chat message
                    </label>
                    <input
                      id="chat-input"
                      type="text"
                      maxLength={500}
                      value={chatText}
                      onChange={(e) => setChatText(e.target.value)}
                      placeholder={user ? 'Cheer (5 msgs / 10s)...' : 'Sign in to chat'}
                    />
                    <button type="submit" className="btn-primary" disabled={chatBusy}>
                      {chatBusy ? '...' : 'Send'}
                    </button>
                  </form>
                </div>
              )}

              {(tab === 'ask' || (tab !== 'chat' && sideTab === 'ask')) && (
                <div style={{ marginTop: 8 }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {['Current score?', 'Top scorer?', 'Top bowler?', 'Recent balls?'].map((q) => (
                      <button
                        key={q}
                        type="button"
                        className="filter-pill"
                        onClick={(e) => void handleAsk(e, q)}
                      >
                        {q}
                      </button>
                    ))}
                  </div>

                  <form className="form-row" onSubmit={(e) => void handleAsk(e)}>
                    <label htmlFor="ask-input" style={{ display: 'none' }}>
                      Ask a question about the match
                    </label>
                    <input
                      id="ask-input"
                      type="text"
                      maxLength={300}
                      value={askQuestion}
                      onChange={(e) => setAskQuestion(e.target.value)}
                      placeholder="Ask score, overs, top scorer..."
                    />
                    <button
                      type="button"
                      onClick={handleVoiceAsk}
                      disabled={listening || askBusy}
                      title="Ask using voice"
                      aria-label="Ask using voice"
                    >
                      {listening ? '🎙️...' : '🎙️'}
                    </button>
                    <button type="submit" className="btn-primary" disabled={askBusy}>
                      {askBusy ? '...' : 'Ask'}
                    </button>
                  </form>

                  {askError && (
                    <div className="error-banner" role="alert">
                      <span>{askError}</span>
                    </div>
                  )}

                  {askHistory.length > 0 && (
                    <div
                      style={{
                        marginTop: 10,
                        maxHeight: 220,
                        overflowY: 'auto',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                      aria-live="polite"
                    >
                      {[...askHistory].reverse().map((item) => (
                        <div key={item.id} className="info-box" style={{ marginTop: 0, padding: 8 }}>
                          <div className="muted" style={{ fontSize: '0.76rem', marginBottom: 2 }}>
                            <strong>Q:</strong> {item.question}
                          </div>
                          <div style={{ fontSize: '0.82rem' }}>
                            <strong>A:</strong> {item.answer}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          </aside>
        </div>
      </main>

      {showAuth && <AuthModal onClose={() => setShowAuth(false)} onSuccess={handleAuthSuccess} />}
    </div>
  );
}
