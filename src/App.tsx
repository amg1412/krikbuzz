import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Activity, ArrowUpRight, BadgeCheck, Bell, Bot, ChevronDown, ChevronRight, CircleHelp, Crown, Flame, MessageCircle, Mic, MicOff, Send, ShieldCheck, Sparkles, Trophy, Volume2, Wifi, WifiOff, X } from 'lucide-react';

type User = { id: string; email: string; name: string; role: 'fan' | 'admin' };
import { type Ball, scoreInnings } from '../server/cricket';
type ChatMessage = { id: string; userId: string; userName: string; text: string; createdAt: string };
type Match = { authenticationEnabled?: boolean; temporaryAccounts?: boolean; id: string; title: string; format: string; venue: string; status: string; innings: number; runs: number; wickets: number; legalBalls: number; overs: string; runRate: string; teams: { name: string; short: string; flag: string; color: string }[] };
type Leader = { userId: string; name: string; points: number };
type InningsSummary = { innings: number; summary: string; highlights: string[]; createdAt: string };
type SpeechResultEvent = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type SpeechRecognizer = { lang: string; interimResults: boolean; onresult: ((event: SpeechResultEvent) => void) | null; onerror: (() => void) | null; onend: (() => void) | null; start: () => void; stop: () => void };
type SpeechRecognizerConstructor = new () => SpeechRecognizer;
const tokenKey = 'krikbuzz-token';
const userKey = 'krikbuzz-user';
const seqKey = 'krikbuzz-demo-seq';
const scoreCacheKey = 'krikbuzz-offline-score-v1';
const decodeVapidKey = (value: string) => {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64 + '='.repeat((4 - base64.length % 4) % 4)), (character) => character.charCodeAt(0));
};
const api = async (path: string, init: RequestInit = {}, token = localStorage.getItem(tokenKey)) => {
  const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers } });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? (response.status >= 500 ? 'The match service is temporarily unavailable. Please try again shortly.' : 'Something went wrong. Please try again.'));
  if (!response.headers.get('content-type')?.includes('application/json') || !result || typeof result !== 'object') throw new Error('The match service returned an unexpected response. Please try again shortly.');
  return result;
};
const formatOver = (ball: Ball) => `${ball.over}.${ball.ball}`;
const ballLabel = (ball: Ball) => ball.isWicket ? 'W' : ball.extra === 'wide' ? 'Wd' : ball.extra === 'no-ball' ? 'Nb' : `${ball.runs}`;

export default function App() {
  const [match, setMatch] = useState<Match | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [summary, setSummary] = useState<InningsSummary | null>(null);
  const [user, setUser] = useState<User | null>(() => { try { return JSON.parse(localStorage.getItem(userKey) ?? 'null') as User | null; } catch { return null; } });
  const [online, setOnline] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [voiceListening, setVoiceListening] = useState(false);
  const [activeTab, setActiveTab] = useState<'commentary' | 'scorecard'>('commentary');
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [chatText, setChatText] = useState('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');
  const lastSeq = useRef(0);
  const feedRef = useRef<HTMLDivElement>(null);
  const recognizerRef = useRef<SpeechRecognizer | null>(null);
  const voiceSupported = typeof window !== 'undefined' && Boolean((window as Window & { SpeechRecognition?: SpeechRecognizerConstructor; webkitSpeechRecognition?: SpeechRecognizerConstructor }).SpeechRecognition || (window as Window & { webkitSpeechRecognition?: SpeechRecognizerConstructor }).webkitSpeechRecognition);
  const pushSupported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  const addBall = useCallback((ball: Ball) => {
    setBalls((current) => {
      const found = current.find((item) => item.seq === ball.seq);
      if (found) return current.map((item) => item.seq === ball.seq ? { ...item, ...ball } : item);
      lastSeq.current = Math.max(lastSeq.current, ball.seq);
      localStorage.setItem(seqKey, String(lastSeq.current));
      return [...current, ball].sort((a, b) => a.seq - b.seq);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    try {
      const cached = JSON.parse(localStorage.getItem(scoreCacheKey) ?? 'null') as { match?: Match; balls?: Ball[]; leaders?: Leader[]; messages?: ChatMessage[]; summary?: InningsSummary | null } | null;
      if (cached?.match) setMatch(cached.match);
      if (cached?.balls) { setBalls(cached.balls); lastSeq.current = Math.max(lastSeq.current, ...cached.balls.map((ball) => ball.seq), 0); }
      if (cached?.leaders) setLeaders(cached.leaders);
      if (cached?.messages) setMessages(cached.messages);
      if (cached?.summary) setSummary(cached.summary);
    } catch { localStorage.removeItem(scoreCacheKey); }
    const refresh = async () => {
      try {
        const matchesResult = await api('/api/matches');
        if (cancelled) return;
        const activeMatch = matchesResult.matches?.[0] as Match | undefined;
        if (!activeMatch) throw new Error('Match details are currently unavailable. Please try again shortly.');
        setMatch(activeMatch);
        setError('');
        setOffline(false);
        const results = await Promise.allSettled([api('/api/matches/demo/leaderboard'), api('/api/matches/demo/chat'), api('/api/matches/demo/summary')]);
        if (cancelled) return;
        if (results[0].status === 'fulfilled') setLeaders(results[0].value.leaderboard);
        if (results[1].status === 'fulfilled') setMessages(results[1].value.messages);
        if (results[2].status === 'fulfilled') setSummary(results[2].value.summary);
      } catch (cause) {
        if (!cancelled) { setOffline(!navigator.onLine); setError((cause as Error).message); }
      }
    };
    void refresh();
    const token = localStorage.getItem(tokenKey);
    if (token) api('/api/auth/me', {}, token).then((result) => { if (!cancelled) setUser(result.user); }).catch(() => { localStorage.removeItem(tokenKey); localStorage.removeItem(userKey); });
    const onOnline = () => { setOffline(false); void refresh(); };
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').then(async (registration) => {
        const subscription = await registration.pushManager.getSubscription();
        if (!cancelled) setPushEnabled(Boolean(subscription));
      }).catch(() => undefined);
    }
    return () => { cancelled = true; window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); };
  }, []);

  useEffect(() => {
    if (!match) return;
    try { localStorage.setItem(scoreCacheKey, JSON.stringify({ match, balls, leaders, messages: messages.slice(-60), summary })); } catch { /* Continue live if storage is full or unavailable. */ }
  }, [match, balls, leaders, messages, summary]);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retryTimer = 0;
    let closed = false;
    let attempts = 0;
    const connect = () => {
      if (closed) return;
      const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${scheme}//${location.host}/ws?matchId=demo&since=${lastSeq.current}`);
      socket.onopen = () => { attempts = 0; setOnline(true); setOffline(false); };
      socket.onclose = () => { setOnline(false); if (!closed) retryTimer = window.setTimeout(connect, Math.min(8000, 700 * 2 ** attempts++)); };
      socket.onerror = () => setOnline(false);
      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as Record<string, unknown>;
          if (data.type === 'ball') { addBall(data as unknown as Ball); setMatch((current) => current && Number(data.innings) > current.innings ? { ...current, innings: Number(data.innings) } : current); }
          if (data.type === 'commentary') setBalls((current) => current.map((ball) => ball.seq === data.seq ? { ...ball, commentary: String(data.commentary) } : ball));
          if (data.type === 'chat') setMessages((current) => [...current.filter((item) => item.id !== (data.message as ChatMessage).id), data.message as ChatMessage].slice(-60));
          if (data.type === 'leaderboard') setLeaders(data.leaderboard as Leader[]);
          if (data.type === 'innings') setMatch((current) => current ? { ...current, innings: Number(data.innings), runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: '0.00' } : current);
          if (data.type === 'innings-summary') setSummary(data.summary as InningsSummary);
          if (data.type === 'connected' && Number(data.currentInnings) > 0) setMatch((current) => current ? { ...current, innings: Number(data.currentInnings) } : current);
        } catch { /* Ignore malformed frames and keep the live connection healthy. */ }
      };
    };
    connect();
    return () => { closed = true; window.clearTimeout(retryTimer); socket?.close(); };
  }, [addBall]);

  useEffect(() => {
    if (!match) return;
    const since = 0;
    api(`/api/matches/${match.id}/balls?since=${since}`).then((result) => (result.balls as Ball[]).forEach(addBall)).catch(() => undefined);
  }, [match?.id, addBall]);

  const currentInnings = match?.innings ?? 1;
  const inningsBalls = useMemo(() => balls.filter((ball) => ball.innings === currentInnings), [balls, currentInnings]);
  const score = useMemo(() => scoreInnings(balls, currentInnings), [balls, currentInnings]);

  const openAuth = (mode: 'login' | 'signup' = 'login') => {
    if (match?.authenticationEnabled === false) { notify('Account sign-in is temporarily unavailable. You can still follow the match.'); return; }
    setAuthMode(mode); setAuthOpen(true);
  };
  const notify = (text: string) => { setToast(text); window.setTimeout(() => setToast(''), 3000); };
  const handleAuth = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy('auth');
    const form = new FormData(event.currentTarget);
    const body = authMode === 'signup' ? { email: form.get('email'), password: form.get('password'), name: form.get('name') } : { email: form.get('email'), password: form.get('password') };
    try {
      const result = await api(`/api/auth/${authMode === 'signup' ? 'signup' : 'login'}`, { method: 'POST', body: JSON.stringify(body) }, null);
      localStorage.setItem(tokenKey, result.token); localStorage.setItem(userKey, JSON.stringify(result.user)); setUser(result.user); setAuthOpen(false); notify(`Welcome${authMode === 'signup' ? ' to the stands' : ' back'}, ${result.user.name.split(' ')[0]}!`);
    } catch (cause) { notify((cause as Error).message); } finally { setBusy(null); }
  };
  const sendChat = async (event: FormEvent) => {
    event.preventDefault();
    if (!chatText.trim()) return;
    if (!user) { openAuth(); return; }
    setBusy('chat');
    try { const result = await api('/api/matches/demo/chat', { method: 'POST', body: JSON.stringify({ text: chatText }) }); setMessages((current) => [...current.filter((item) => item.id !== result.message.id), result.message].slice(-60)); setChatText(''); }
    catch (cause) { notify((cause as Error).message); } finally { setBusy(null); }
  };
  const askQuestion = async (text: string, fromVoice = false) => {
    if (!text.trim()) return;
    if (offline) { setAnswer('You are offline. Reconnect to ask a new question; the saved scorecard is still available.'); return; }
    setBusy('ask'); setAnswer('');
    try {
      const result = await api('/api/matches/demo/ask', { method: 'POST', body: JSON.stringify({ question: text }) });
      setAnswer(result.answer);
      if (fromVoice && 'speechSynthesis' in window) { window.speechSynthesis.cancel(); window.speechSynthesis.speak(new SpeechSynthesisUtterance(result.answer)); }
    } catch (cause) { setAnswer((cause as Error).message); } finally { setBusy(null); }
  };
  const askMatch = (event: FormEvent) => { event.preventDefault(); void askQuestion(question); };
  const startVoiceAsk = () => {
    const speechWindow = window as Window & { SpeechRecognition?: SpeechRecognizerConstructor; webkitSpeechRecognition?: SpeechRecognizerConstructor };
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) { notify('Voice input is not supported in this browser.'); return; }
    if (voiceListening) { recognizerRef.current?.stop(); return; }
    const recognizer = new Recognition();
    recognizer.lang = 'en-IN';
    recognizer.interimResults = false;
    recognizer.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript.trim();
      if (!transcript) return;
      setQuestion(transcript);
      void askQuestion(transcript, true);
    };
    recognizer.onerror = () => { setVoiceListening(false); notify('Voice input could not be heard. Try again or type your question.'); };
    recognizer.onend = () => setVoiceListening(false);
    recognizerRef.current = recognizer;
    try { recognizer.start(); setVoiceListening(true); } catch { notify('Voice input is already active.'); }
  };
  const togglePushNotifications = async () => {
    if (!user) { openAuth(); return; }
    if (!pushSupported) { notify('Push notifications are not supported in this browser.'); return; }
    setBusy('push');
    try {
      const registration = await navigator.serviceWorker.ready;
      const current = await registration.pushManager.getSubscription();
      if (current && pushEnabled) {
        await api('/api/push/subscribe', { method: 'DELETE', body: JSON.stringify({ endpoint: current.endpoint }) });
        await current.unsubscribe();
        setPushEnabled(false);
        notify('Wicket notifications are off.');
      } else {
        const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
        if (permission !== 'granted') throw new Error('Allow notifications in your browser settings to get wicket alerts.');
        const config = await api('/api/push/vapid-public-key');
        if (!config.enabled || !config.publicKey) throw new Error('Push notifications are not configured on this server.');
        const subscription = current ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeVapidKey(config.publicKey) });
        await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: subscription.toJSON() }) });
        setPushEnabled(true);
        notify('Wicket alerts are on — we will notify you when the stumps fly.');
      }
    } catch (cause) { notify((cause as Error).message); } finally { setBusy(null); }
  };
  const speakAnswer = () => { if (answer && 'speechSynthesis' in window) { window.speechSynthesis.cancel(); window.speechSynthesis.speak(new SpeechSynthesisUtterance(answer)); } };
  const sendPrediction = async (bucket: string) => {
    if (!user) { openAuth(); return; }
    const innings = match?.innings ?? 1;
    const over = Math.floor(score.legal / 6);
    setBusy(`prediction-${bucket}`);
    try { await api('/api/matches/demo/predictions', { method: 'POST', body: JSON.stringify({ innings, over, bucket }) }); notify(`Locked in: ${bucket} runs this over.`); }
    catch (cause) { notify((cause as Error).message); } finally { setBusy(null); }
  };
  const signOut = () => { localStorage.removeItem(tokenKey); localStorage.removeItem(userKey); setUser(null); notify('You have signed out.'); };
  const displayBalls = [...inningsBalls].reverse();
  const targetTeam = match?.teams[(currentInnings - 1) % match.teams.length];
  const inningsOrdinal = currentInnings % 2 ? '1ST' : '2ND';
  const batters = score.batters;

  if (!match) return <div className="loading-screen"><div className="brand-mark">K</div>{error ? <div className="startup-error" role="alert"><strong>We couldn’t load the match</strong><p>{error}</p><button className="sign-in" onClick={() => window.location.reload()}>Try again</button></div> : <span>Getting the ground ready…</span>}</div>;
  return <div className="app-shell">
    <header className="topbar">
      <a className="brand" href="#home" aria-label="Krikbuzz Live home"><span className="brand-mark">K</span><span className="brand-name">krikbuzz<span>live</span></span></a>
      <nav className="main-nav" aria-label="Main navigation"><a className="nav-item active" href="#match">Matches</a><a className="nav-item" href="#standings">Leaderboard</a><a className="nav-item" href="#fans">Fan zone</a></nav>
      <div className="top-actions"><button className={`icon-button notification-button ${pushEnabled ? 'push-enabled' : ''}`} onClick={togglePushNotifications} disabled={busy === 'push'} aria-label={pushEnabled ? 'Turn off wicket notifications' : 'Enable wicket notifications'} aria-pressed={pushEnabled} title={pushEnabled ? 'Wicket alerts enabled' : 'Enable wicket alerts'}><Bell size={18}/>{pushEnabled && <i/>}</button>{user ? <div className="user-menu"><span className="avatar">{user.name.slice(0, 1).toUpperCase()}</span><span className="user-name">{user.name.split(' ')[0]}</span><button className="text-button" onClick={signOut}>Sign out</button></div> : <div className="auth-actions"><button className="sign-in" onClick={() => openAuth()}>Sign in</button><button className="sign-in register-button" onClick={() => openAuth('signup')}>Register <ArrowUpRight size={15}/></button></div>}</div>
    </header>
    <main id="home" className="page-wrap">
      <div className="breadcrumb"><span>Home</span><ChevronRight size={13}/><span>International</span><ChevronRight size={13}/><strong>Match centre</strong></div>
      {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss"><X size={15}/></button></div>}
      <section id="match" className="match-heading"><div><div className="eyebrow">INTERNATIONAL · T20 SERIES</div><h1>{match.title}</h1><p>{match.format}<span className="dot-separator">·</span>{match.venue}</p></div><div className="heading-status">{offline && <span className="offline-badge" role="status"><WifiOff size={12}/> OFFLINE · SAVED SCORECARD</span>}<div className="live-pill"><span className="live-dot"/> LIVE NOW <span className="live-divider"/><span className="network-state">{online ? <><Wifi size={13}/> CONNECTED</> : <><WifiOff size={13}/> RECONNECTING</>}</span></div></div></section>
      <section className="scoreboard" aria-label="Live scoreboard">
        <div className="score-main"><div className="innings-label"><span className="innings-marker" style={{ backgroundColor: targetTeam?.color }}/>{targetTeam?.name ?? 'India'} <span>· {inningsOrdinal} INNINGS</span></div><div className="score-line"><strong className="big-score">{score.runs}<span>/</span>{score.wickets}</strong><span className="score-overs">({score.overs} ov)</span></div><div className="score-subline"><span>CRR <b>{score.rate}</b></span><i/><span>PROJECTED <b>{(Number(score.rate) * 20).toFixed(0)}</b></span></div></div>
        <div className="score-teams">{match.teams.map((team, index) => <div className={`team-row ${(currentInnings - 1) % match.teams.length === index ? 'batting' : ''}`} key={team.short}><div className="team-identity"><span className="team-flag">{team.flag}</span><div><strong>{team.name}</strong><small>{index === 0 ? 'THE MEN IN BLUE' : 'THE BAGGY GREENS'}</small></div></div><span className="team-score">{(currentInnings - 1) % match.teams.length === index ? `${score.runs}/${score.wickets}` : currentInnings % 2 === 0 ? (() => { const previous = scoreInnings(balls, currentInnings - 1); return `${previous.runs}/${previous.wickets}`; })() : '—'}</span><ChevronRight size={16}/></div>)}</div>
        <div className="score-footer"><span><Activity size={14}/> {match.venue}</span><span className="updated-live"><span className="mini-pulse"/> BALL-BY-BALL LIVE</span></div>
      </section>
      {summary && <section className="innings-summary-card" aria-label={`Innings ${summary.innings} AI summary`}><div className="summary-heading"><span className="summary-sparkle"><Sparkles size={16}/></span><div><span className="section-kicker">INNINGS {summary.innings % 2 ? 1 : 2} RECAP</span><h2>AI innings summary</h2></div><span className="summary-ai"><Bot size={13}/> GROQ AI</span></div><p className="summary-copy">{summary.summary}</p><ol className="summary-highlights">{summary.highlights.slice(0, 3).map((highlight, index) => <li key={`${summary.innings}-${index}`}><span>{String(index + 1).padStart(2, '0')}</span>{highlight}</li>)}</ol></section>}
      <div className="content-grid">
        <div className="main-column">
          <section className="moment-card"><div className="moment-icon"><Sparkles size={17}/></div><div className="moment-copy"><span className="moment-kicker">THE MOMENT</span><p>{inningsBalls.length ? inningsBalls.at(-1)?.commentary ?? 'The crowd is on its feet — the next ball is coming up.' : 'The players are taking their positions. The first ball is just around the corner.'}</p></div><span className="ai-tag"><Bot size={13}/> AI INSIGHT</span></section>
          <section className="feed-card"><div className="section-head"><div><span className="section-kicker">FOLLOW EVERY BALL</span><h2>Match feed</h2></div><button className="feed-filter">All moments <ChevronDown size={14}/></button></div><div className="tabs" role="tablist"><button className={activeTab === 'commentary' ? 'tab active' : 'tab'} onClick={() => setActiveTab('commentary')} role="tab" aria-selected={activeTab === 'commentary'}>Commentary</button><button className={activeTab === 'scorecard' ? 'tab active' : 'tab'} onClick={() => setActiveTab('scorecard')} role="tab" aria-selected={activeTab === 'scorecard'}>Scorecard</button></div>
            {activeTab === 'commentary' ? <div className="commentary-list" ref={feedRef}>{displayBalls.length === 0 ? <div className="feed-empty"><div className="empty-ball">•</div><strong>First ball loading…</strong><span>Settle in — the live feed starts in a moment.</span></div> : displayBalls.map((ball, index) => <article className={`ball-item ${ball.isWicket ? 'wicket-item' : ''}`} key={ball.seq}><div className="ball-time"><span>{formatOver(ball)}</span><small>{index === 0 ? 'JUST NOW' : `${Math.max(1, Math.round((Date.now() - new Date(ball.createdAt).getTime()) / 60000))}M AGO`}</small></div><div className="ball-rail"><span className={`delivery-badge ${ball.isWicket ? 'wicket' : ball.runs === 4 || ball.runs === 6 ? 'boundary' : ''}`}>{ballLabel(ball)}</span><i/></div><div className="ball-story"><div className="ball-meta"><strong>{ball.bowler}</strong><span>to</span><strong>{ball.batsman}</strong>{ball.isWicket && <span className="wicket-tag">WICKET</span>}</div><p>{ball.commentary ?? (ball.isWicket ? `${ball.dismissal ?? 'Wicket'}! A huge moment in the innings.` : `${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} from the delivery.`)}</p></div></article>)}</div> : <div className="scorecard-table-wrap"><table className="scorecard-table"><thead><tr><th>BATTER</th><th>R</th><th>B</th><th>4s</th><th>6s</th><th>SR</th></tr></thead><tbody>{batters.length ? batters.map(([name, stats]) => <tr key={name}><td><strong>{name}</strong><small>{stats.dismissal ?? 'not out'}</small></td><td>{stats.runs}</td><td>{stats.balls}</td><td>{stats.fours}</td><td>{stats.sixes}</td><td>{stats.balls ? (stats.runs / stats.balls * 100).toFixed(1) : '—'}</td></tr>) : <tr><td colSpan={6} className="empty-table">No batting data yet. Waiting for the first delivery.</td></tr>}</tbody></table><div className="scorecard-total">Extras <b>{score.extras}</b></div><table className="scorecard-table"><thead><tr><th>BOWLER</th><th>O</th><th>R</th><th>W</th><th>ECON</th></tr></thead><tbody>{score.bowlers.map(([name, stats]) => <tr key={name}><td><strong>{name}</strong></td><td>{Math.floor(stats.legal / 6)}.{stats.legal % 6}</td><td>{stats.runs}</td><td>{stats.wickets}</td><td>{stats.legal ? (stats.runs * 6 / stats.legal).toFixed(2) : '—'}</td></tr>)}</tbody></table><div className="scorecard-total">TOTAL <b>{score.runs}/{score.wickets}</b><span>({score.overs} overs)</span></div></div>}
            <div className="feed-end"><span/><span>YOU'RE ALL CAUGHT UP</span><span/></div>
          </section>
        </div>
        <aside className="side-column">
          <section className="predict-card"><div className="card-title-row"><div className="predict-icon"><Flame size={16}/></div><div><span className="section-kicker">PLAY ALONG</span><h2>Predict the over</h2></div><span className="points-chip"><Trophy size={12}/> +10 PTS</span></div><p className="predict-copy">How many runs will <b>over {Math.floor(score.legal / 6) + 1}</b> bring?</p><div className="prediction-options">{['0-5', '6-10', '11+'].map((bucket) => <button key={bucket} onClick={() => sendPrediction(bucket)} disabled={busy !== null || score.legal % 6 !== 0} className="prediction-choice"><strong>{bucket}</strong><span>RUNS</span></button>)}</div><div className="lock-note"><ShieldCheck size={13}/>{score.legal % 6 === 0 ? 'Locks when the next over begins' : `Next over starts after ${6 - score.legal % 6} more ball${6 - score.legal % 6 === 1 ? '' : 's'}`}</div></section>
          <section id="standings" className="leaderboard-card"><div className="section-head compact"><div><span className="section-kicker">THE CROWD'S PICKS</span><h2>Fan leaderboard</h2></div><button className="more-button" aria-label="More leaderboard options"><ChevronRight size={17}/></button></div><div className="leader-list">{leaders.length === 0 ? <div className="leader-empty"><Trophy size={20}/><span>First predictions are in. Make yours!</span></div> : leaders.slice(0, 4).map((leader, index) => <div className={`leader-row ${user?.id === leader.userId ? 'you' : ''}`} key={leader.userId}><span className={`rank rank-${index + 1}`}>{index === 0 ? <Crown size={13}/> : `0${index + 1}`}</span><span className={`leader-avatar avatar-${index + 1}`}>{leader.name.slice(0, 1).toUpperCase()}</span><span className="leader-name">{leader.name}{user?.id === leader.userId && <small>YOU</small>}</span><strong className="leader-points">{leader.points}<small> pts</small></strong></div>)}</div><button className="leader-cta" onClick={() => user ? notify('You are on the leaderboard. Make a prediction to climb!') : openAuth()}>View full leaderboard <ChevronRight size={14}/></button></section>
          <section id="fans" className="ask-card"><div className="ask-header"><div className="ask-logo"><Sparkles size={17}/></div><div><span className="section-kicker">YOUR MATCH COMPANION</span><h2>Ask the match</h2></div><span className="beta-tag">AI + VOICE</span></div><p className="ask-intro">Curious about the game? Ask me anything happening out there.</p><div className="suggestion-row"><button onClick={() => setQuestion('Who is the top scorer?')}>Top scorer?</button><button onClick={() => setQuestion('What is the current score?')}>Current score?</button></div><form className="ask-form" onSubmit={askMatch}><label className="sr-only" htmlFor="ask-input">Ask a question about the match</label><input id="ask-input" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask about this match…" maxLength={240}/><button className={`voice-button ${voiceListening ? 'listening' : ''}`} type="button" onClick={startVoiceAsk} disabled={!voiceSupported || busy === 'ask'} aria-label={voiceListening ? 'Stop voice question' : 'Ask using your voice'} title={voiceSupported ? 'Ask using your voice' : 'Voice input is not supported'}>{voiceListening ? <MicOff size={15}/> : <Mic size={15}/>}</button><button className="ask-submit" type="submit" disabled={busy === 'ask' || !question.trim()} aria-label="Ask"><ArrowUpRight size={17}/></button></form>{voiceListening && <div className="voice-status" role="status"><span/>Listening — ask about the score, top scorer, or last over.</div>}{busy === 'ask' && <div className="answer-box thinking"><span className="typing-dots">···</span> Checking the live scorecard</div>}{answer && busy !== 'ask' && <div className="answer-box"><span className="answer-icon"><Bot size={14}/></span><p>{answer}</p><button className="speak-answer" onClick={speakAnswer} aria-label="Read answer aloud" title="Read answer aloud"><Volume2 size={14}/></button></div>}<div className="verified-note"><BadgeCheck size={13}/> Answers grounded in live match data</div></section>
          <section className="chat-card"><div className="section-head compact"><div><span className="section-kicker">FAN ZONE</span><h2><MessageCircle size={16}/> Stands chat</h2></div><span className="chat-online"><i/> LIVE</span></div><div className="chat-messages" aria-live="polite">{messages.length === 0 ? <div className="chat-empty">The stands are quiet. Start the conversation!</div> : messages.slice(-5).map((message) => <div className="chat-message" key={message.id}><span className="chat-avatar">{message.userName.slice(0, 1).toUpperCase()}</span><div><strong>{message.userName}</strong><p>{message.text}</p></div></div>)}</div><form className="chat-form" onSubmit={sendChat}><label className="sr-only" htmlFor="chat-input">Write a message to the fan chat</label><input id="chat-input" value={chatText} onChange={(event) => setChatText(event.target.value)} maxLength={280} placeholder={user ? 'Say something to the stands…' : 'Sign in to join the chat'} onFocus={() => !user && openAuth()}/><button type="submit" disabled={busy === 'chat' || !chatText.trim()} aria-label="Send message"><Send size={15}/></button></form><div className="chat-safety"><ShieldCheck size={12}/> Keep it kind. 5 messages / 10 sec.</div></section>
        </aside>
      </div>
      <footer className="page-footer"><span>© 2026 Krikbuzz Live</span><span>Built for the love of the game <span className="footer-heart">♥</span></span><button onClick={() => notify('Live scores are simulated for this demo match.')}>About this demo <CircleHelp size={13}/></button></footer>
    </main>
    {toast && <div className="toast" role="status"><BadgeCheck size={16}/>{toast}</div>}
    {authOpen && <div className="modal-backdrop" role="presentation" onClick={(event) => event.target === event.currentTarget && setAuthOpen(false)}><section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title"><button className="modal-close" onClick={() => setAuthOpen(false)} aria-label="Close"><X size={18}/></button><span className="auth-mark"><span className="brand-mark">K</span></span><span className="section-kicker">YOUR SEAT IN THE STANDS</span><h2 id="auth-title">{authMode === 'login' ? 'Welcome back' : 'Join the crowd'}</h2><p>{authMode === 'login' ? 'Sign in to predict, chat, and climb the leaderboard.' : 'Create your fan account to make every over count.'}</p><form onSubmit={handleAuth} className="auth-form">{authMode === 'signup' && <label>Your name<input name="name" autoComplete="name" required maxLength={48} placeholder="e.g. Arjun Mehta"/></label>}<label>Email address<input name="email" type="email" autoComplete="email" required placeholder="you@example.com"/></label><label>Password<input name="password" type="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} minLength={8} required placeholder="At least 8 characters"/></label><button className="auth-submit" type="submit" disabled={busy === 'auth'}>{busy === 'auth' ? 'One moment…' : authMode === 'login' ? 'Sign in to Krikbuzz' : 'Create my account'} <ArrowUpRight size={16}/></button></form><div className="auth-switch">{authMode === 'login' ? 'New to the stands?' : 'Already have an account?'} <button onClick={() => setAuthMode(authMode === 'login' ? 'signup' : 'login')}>{authMode === 'login' ? 'Create account' : 'Sign in'}</button></div><div className="auth-privacy"><ShieldCheck size={13}/> {match.temporaryAccounts ? 'Demo accounts and chat may reset when the service restarts.' : 'Your account stays yours. Always.'}</div></section></div>}
    <button className="scroll-top" aria-label="Scroll to top" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}><ArrowUpRight size={16}/></button>
  </div>;
}
