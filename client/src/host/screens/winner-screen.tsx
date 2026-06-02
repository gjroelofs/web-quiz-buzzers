import { useEffect } from "react";
import { motion } from "framer-motion";
import type { GameState } from "@shared/game-state";
import { gameSession } from "@client/state/game-session";
import { useConfetti } from "@client/lib/use-confetti";
import { useScreenShake } from "@client/lib/use-screen-shake";
import {
  AnimatedBg,
  CountUp,
  MagneticButton,
  OrbitingRays,
  Shockwave,
  SlamIn,
  SplitText,
  flashScreen,
} from "@client/anim";

interface Props {
  state: GameState;
}

export function WinnerScreen({ state }: Props) {
  const ranked = [...state.players].sort((a, b) => b.score - a.score);
  const topScore = ranked[0]?.score ?? 0;
  const winners = ranked.filter((p) => p.score === topScore);
  const isCoWin = winners.length > 1;
  const { storm, cannons } = useConfetti();
  const shake = useScreenShake();

  useEffect(() => {
    flashScreen("gold", 0.95, 1.0);
    shake("hard");
    storm();
    const t = setTimeout(() => cannons(), 1200);
    const t2 = setTimeout(() => cannons(), 2400);
    return () => {
      clearTimeout(t);
      clearTimeout(t2);
    };
  }, [storm, cannons, shake]);

  return (
    <div className="min-h-screen text-cyan-100 px-8 py-6 flex flex-col items-center relative overflow-hidden">
      <AnimatedBg variant="rays" />
      <OrbitingRays
        size={1700}
        speed="slow"
        className="absolute -inset-1/4 m-auto opacity-50 pointer-events-none"
      />
      <OrbitingRays
        size={1100}
        speed="fast"
        className="absolute inset-0 m-auto opacity-30 pointer-events-none"
      />

      <div className="border-2 border-neon-pink/40 rounded-xl bg-black/40 backdrop-blur-sm px-10 py-6 flex flex-col items-center">
        <SlamIn flash="gold" scaleFrom={4.5} durationIn={0.7}>
          <h1 className="text-6xl md:text-7xl font-display text-neon-gold tracking-widest text-glow-gold animate-chromatic-shake">
            {isCoWin ? "WINNERS!" : "WINNER!"}
          </h1>
        </SlamIn>

        {ranked[0] && (
          <motion.p
            initial={{ y: 30, opacity: 0, scale: 0.7 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            transition={{ delay: 0.7, duration: 0.6, ease: [0.34, 1.56, 0.64, 1] }}
            className="mt-3 text-8xl md:text-9xl font-display text-neon-pink text-glow-pink"
          >
            <SplitText
              text={winners.map((w) => w.name).join(" & ")}
              stagger={0.08}
              duration={0.7}
              delay={0.8}
              ease="back.out(2.5)"
              animKey={winners.map((w) => w.id).join("-")}
            />
          </motion.p>
        )}
      </div>

      <div className="mt-12 flex items-end gap-8 w-full max-w-2xl mx-auto relative z-10 h-[50vh]">
        {ranked.map((player, idx) => {
          const isWinner = player.score === topScore;
          const ratio = topScore > 0 ? player.score / topScore : 0;
          return (
            <motion.div
              key={player.id}
              initial={{ y: 100, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{
                duration: 0.6,
                delay: 1.0 + idx * 0.15,
                ease: [0.16, 1.4, 0.3, 1],
              }}
              className="flex-1 flex flex-col items-center h-full"
              style={{ containerType: "inline-size" }}
            >
              <div className="relative shrink-0">
                {isWinner && idx === 0 && <Shockwave active color="#ffd700" size={160} rings={3} />}
                <motion.div
                  animate={isWinner ? { y: [0, -6, 0] } : {}}
                  transition={{ duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
                >
                  {(() => {
                    const rank = ranked.filter((p) => p.score > player.score).length + 1;
                    if (rank > 3) return null;
                    const colors = {
                      1: { fill: "#ffd700", glow: "drop-shadow(0 0 8px #ffd700) drop-shadow(0 0 20px #ffa500)" },
                      2: { fill: "#c0c0c0", glow: "drop-shadow(0 0 8px #c0c0c0) drop-shadow(0 0 16px #8a9ba8)" },
                      3: { fill: "#cd7f32", glow: "drop-shadow(0 0 8px #cd7f32) drop-shadow(0 0 16px #8b4513)" },
                    }[rank as 1 | 2 | 3];
                    return (
                      <svg width="144" height="144" viewBox="0 0 64 64" style={{ filter: colors.glow }}>
                        {/* Ribbon */}
                        <path d="M22 4l10 20 10-20" fill={colors.fill} opacity="0.5" />
                        {/* Medal circle */}
                        <circle cx="32" cy="38" r="18" fill={colors.fill} />
                        <circle cx="32" cy="38" r="14" fill="none" stroke="#fff" strokeWidth="1.5" opacity="0.4" />
                        {/* Rank number */}
                        <text x="32" y="44" textAnchor="middle" fontSize="18" fontWeight="bold" fill="#000" opacity="0.7">{rank}</text>
                      </svg>
                    );
                  })()}
                </motion.div>
              </div>
              <div className="flex-1 w-full flex flex-col items-center justify-end mt-2">
                {ratio < 0.4 && (
                  <>
                    <p className={`font-display tracking-wider w-full text-center overflow-hidden text-ellipsis whitespace-nowrap h-[2.5rem] flex items-center justify-center ${isWinner ? "text-neon-gold text-glow-gold" : ""}`} style={{ fontSize: `clamp(0.9rem, ${Math.min(80, 100 / Math.max(player.name.length, 1))}cqi, 2.5rem)` }}>
                      {player.name}
                    </p>
                    <p className={`font-display tabular-nums text-3xl mb-1 ${isWinner ? "text-neon-gold text-glow-gold" : "text-yellow-300"}`} style={{ fontSize: "clamp(1.75rem, 22cqi, 3rem)" }}>
                      <CountUp value={player.score} duration={1.2} delay={1.0 + idx * 0.1} />
                    </p>
                  </>
                )}
                <motion.div
                  initial={{ height: 0 }}
                  animate={{ height: `${ratio * 100}%` }}
                  transition={{ duration: 1.0, delay: 1.2 + idx * 0.1, ease: [0.16, 1, 0.3, 1] }}
                  className={`w-full rounded-t overflow-hidden shrink-0 flex flex-col items-center justify-start pt-2 ${
                    (() => {
                      const rank = ranked.filter((p) => p.score > player.score).length + 1;
                      if (rank === 1) return "bg-gradient-to-b from-yellow-300 to-yellow-500 shadow-neon-gold";
                      if (rank === 2) return "bg-gradient-to-b from-gray-200 to-gray-400";
                      if (rank === 3) return "bg-gradient-to-b from-orange-300 to-orange-600";
                      return "bg-gradient-to-b from-white/60 to-white/40";
                    })()
                  }`}
                >
                  {ratio >= 0.4 && (
                    <>
                      <p className="font-display tracking-wider w-full text-center overflow-hidden text-ellipsis whitespace-nowrap h-[2.5rem] flex items-center justify-center text-black/80 px-1" style={{ fontSize: `clamp(0.9rem, ${Math.min(80, 100 / Math.max(player.name.length, 1))}cqi, 2.5rem)` }}>
                        {player.name}
                      </p>
                      <p className="font-display tabular-nums text-black/80" style={{ fontSize: "clamp(1.75rem, 22cqi, 3rem)" }}>
                        <CountUp value={player.score} duration={1.2} delay={1.0 + idx * 0.1} />
                      </p>
                    </>
                  )}
                </motion.div>
              </div>
            </motion.div>
          );
        })}
      </div>
      {/* Full scores */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 2.4, duration: 0.5 }}
        className="mt-16 relative"
      >
        <span className="absolute inset-0 rounded animate-pulse-ring border-2 border-neon-pink" />
        <MagneticButton
          onClick={() => gameSession.send({ type: "RESET_GAME" })}
          strength={0.45}
          className="relative px-12 py-6 bg-neon-pink text-black font-display text-2xl uppercase tracking-[0.3em] rounded shadow-neon overflow-hidden"
        >
          <span className="relative z-10">Play Again</span>
          <span className="scan-sweep-bar animate-scan-sweep" />
        </MagneticButton>
      </motion.div>
    </div>
  );
}
