import { motion } from "framer-motion";
import type { GameState } from "@shared/game-state";
import { TIEBREAKER_WINDOW_MS } from "@shared/scoring";
import { PlayerAvatar } from "../components/player-avatar";
import { CountdownBar } from "../components/countdown-bar";
import { AnimatedBg, CountUp, ScanSweep, SlamIn, SplitText } from "@client/anim";

interface Props {
  state: GameState;
}

const COLORS = [
  "bg-blue-500 text-white",
  "bg-orange-500 text-black",
  "bg-green-500 text-black",
  "bg-yellow-400 text-black",
];

export function TiebreakerScoreboardScreen({ state }: Props) {
  const players = [...state.players].sort((a, b) => b.score - a.score);
  const top = players[0]?.score ?? 1;
  return (
    <div className="min-h-screen text-cyan-100 px-8 py-6 flex flex-col relative">
      <AnimatedBg variant="grid" />
      <SlamIn flash="cyan" animKey="tiebreaker-sb">
        <h1 className="text-6xl md:text-7xl font-display text-center text-neon-pink tracking-wider text-glow-pink">
          SCOREBOARD
        </h1>
      </SlamIn>
      <p className="text-center text-sm opacity-80 mt-2 font-display tracking-widest uppercase">
        Final scores
      </p>
      <ul className="mt-10 space-y-4 max-w-3xl mx-auto w-full">
        {players.map((p, idx) => {
          const ratio = top > 0 ? p.score / top : 0;
          const isTop = idx === 0;
          return (
            <motion.li
              layout
              key={p.id}
              initial={{ x: -60, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              transition={{ delay: 0.3 + idx * 0.15, type: "spring", stiffness: 220, damping: 18 }}
              className={`flex items-center gap-3 rounded p-1 ${isTop ? "ring-2 ring-neon-gold shadow-neon-gold" : ""}`}
            >
              <span className={`w-7 text-right font-display ${isTop ? "text-neon-gold text-2xl" : "text-yellow-300 text-xl"}`}>
                {idx + 1}
              </span>
              <PlayerAvatar player={p} size="sm" highlight={isTop} />
              <span className={`font-display tracking-wider w-32 truncate ${isTop ? "text-neon-gold" : ""}`}>{p.name}</span>
              <div className="flex-1 h-7 bg-cyan-950/80 rounded overflow-hidden relative border border-cyan-900">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.max(0, ratio) * 100}%` }}
                  transition={{ duration: 1.0, delay: 0.5 + idx * 0.12, ease: [0.16, 1, 0.3, 1] }}
                  className={`h-full ${isTop ? "bg-gradient-to-r from-neon-pink via-neon-gold to-yellow-200" : "bg-gradient-to-r from-pink-500 to-yellow-300"} relative overflow-hidden`}
                >
                  <ScanSweep />
                </motion.div>
              </div>
              <span className="w-20 text-right font-display tabular-nums">
                <CountUp value={p.score} duration={0.8} delay={0.5 + idx * 0.1} className={isTop ? "text-neon-gold text-xl" : ""} />
              </span>
            </motion.li>
          );
        })}
      </ul>
    </div>
  );
}

export function TiebreakerAnnounceScreen({ state }: Props) {
  const tiedPlayers = state.players.filter((p) => state.tiebreakerPlayerIds?.includes(p.id));
  return (
    <div className="min-h-screen text-cyan-100 px-8 py-6 flex flex-col items-center justify-center relative">
      <AnimatedBg variant="danger" />
      <SlamIn flash="pink" animKey="tiebreaker-announce">
        <h1 className="text-7xl md:text-8xl font-display text-neon-pink tracking-wider text-glow-pink text-center">
          TIE-BREAKER!
        </h1>
      </SlamIn>
      <motion.p
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.6, duration: 0.5 }}
        className="mt-6 text-2xl font-display tracking-widest text-center text-cyan-200"
      >
        Speed round for:
      </motion.p>
      <motion.div
        initial={{ opacity: 0, scale: 0.8 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ delay: 0.9, duration: 0.5, ease: [0.16, 1.4, 0.3, 1] }}
        className="mt-6 flex gap-6 flex-wrap justify-center"
      >
        {tiedPlayers.map((p) => (
          <div key={p.id} className="flex flex-col items-center gap-2">
            <PlayerAvatar player={p} size="lg" highlight />
            <span className="font-display text-neon-gold text-xl tracking-wider">{p.name}</span>
          </div>
        ))}
      </motion.div>
    </div>
  );
}

export function TiebreakerQuestionScreen({ state }: Props) {
  const q = state.currentQuestion;
  if (!q) return null;
  const totalMs = TIEBREAKER_WINDOW_MS;
  return (
    <div className="min-h-screen text-cyan-100 flex flex-col px-8 py-6 relative">
      <AnimatedBg variant="spotlight" />
      <header className="flex items-baseline justify-between text-xs uppercase tracking-widest opacity-80 font-display">
        <span className="text-neon-pink">⚡ Tie-Breaker</span>
        {q.category && <span>{q.category}</span>}
      </header>
      <CountdownBar endsAt={state.buzzWindowEndsAt} totalMs={totalMs} className="mt-2" />
      <div className="flex-1 flex flex-col justify-center max-w-4xl mx-auto w-full">
        <h2 className="text-4xl md:text-5xl font-display text-center leading-tight mt-4">
          <SplitText text={q.text} stagger={0.04} duration={0.5} ease="back.out(1.7)" animKey="tb-q" />
        </h2>
        <div className="grid grid-cols-2 gap-4 mt-10">
          {q.answers.map((ans, i) => (
            <motion.div
              key={i}
              initial={{ scale: 0.7, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ delay: 0.6 + i * 0.12, type: "spring", stiffness: 200, damping: 16 }}
              className={`${COLORS[i]} rounded-lg px-6 py-5 text-2xl font-display tracking-wider text-center relative overflow-hidden`}
            >
              {ans}
              <ScanSweep />
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function TiebreakerRevealScreen({ state }: Props) {
  const q = state.currentQuestion;
  const reveal = state.lastReveal;
  if (!q || !reveal) return null;
  const tiedPlayers = state.players.filter((p) => state.tiebreakerPlayerIds?.includes(p.id));
  const sorted = [...tiedPlayers].sort((a, b) => b.score - a.score);
  const topScore = sorted[0]?.score ?? 0;
  const winners = sorted.filter((p) => p.score === topScore);
  const isCoWin = winners.length > 1;

  return (
    <div className="min-h-screen text-cyan-100 px-8 py-6 flex flex-col items-center relative">
      <AnimatedBg variant="rays" />
      <SlamIn flash="gold" animKey="tb-reveal">
        <h1 className="text-5xl md:text-6xl font-display text-neon-gold tracking-wider text-glow-gold text-center">
          {isCoWin ? "CO-WINNERS!" : "TIE BROKEN!"}
        </h1>
      </SlamIn>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.5 }}
        className="mt-4 text-xl font-display text-center"
      >
        Correct answer: <span className="text-neon-green">{q.answers[reveal.correctIndex]}</span>
      </motion.div>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.8 }}
        className="mt-8 flex gap-6 flex-wrap justify-center"
      >
        {sorted.map((p) => {
          const delta = reveal.scoreDeltas[p.id] ?? 0;
          return (
            <div key={p.id} className="flex flex-col items-center gap-2">
              <PlayerAvatar player={p} size="lg" highlight={winners.some((w) => w.id === p.id)} />
              <span className="font-display text-lg tracking-wider">{p.name}</span>
              <span className={`font-display text-sm ${delta > 0 ? "text-neon-green" : "text-red-400"}`}>
                {delta > 0 ? `+${delta}` : delta === 0 ? "—" : `${delta}`}
              </span>
            </div>
          );
        })}
      </motion.div>
      {isCoWin && (
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1.2 }}
          className="mt-8 text-2xl font-display text-neon-gold text-glow-gold text-center"
        >
          {winners.map((w) => w.name).join(" & ")} — you're all winners!
        </motion.p>
      )}
    </div>
  );
}
