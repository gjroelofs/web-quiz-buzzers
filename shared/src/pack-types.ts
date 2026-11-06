import { z } from "zod";

// Pack JSON authoring format. Single source of truth for both the
// server-side loader (Zod runtime validation) and the TS types used
// throughout the codebase.

export const MediaSchema = z
  .object({
    type: z.enum(["image", "audio"]),
    // Block path-traversal in pack-supplied paths. Paths starting with /
    // are resolved relative to the static /public dir; bare names are
    // resolved relative to /public/media/{packId}/ at render time.
    src: z
      .string()
      .min(1)
      .max(500)
      .refine((s) => !s.includes(".."), {
        message: "media src must not contain '..'",
      }),
  })
  .nullable();

export const QuestionSchema = z.object({
  text: z.string().min(1).max(500),
  answers: z.array(z.string().min(1).max(120)).min(2).max(4),
  correct: z.number().int().min(0).max(3),
  category: z.string().min(1).max(60),
  difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  media: MediaSchema.optional().default(null),
}).refine((q) => q.correct < q.answers.length, {
  message: "correct index must be within answers array bounds",
  path: ["correct"],
});

// A round's "type" selects its mechanic + scoring. The round's ordered
// position in the pack is purely presentational (round numbering/labels).
//   - buzz  : first-to-buzz, steal on wrong. Baseline 100. Questions may
//             carry media (image/audio) or be text-only.
//   - speed : everyone answers in a window, faster correct = more.
//   - wager : each player bets a fraction of their score, then answers.
export const RoundTypeSchema = z.enum(["buzz", "speed", "wager"]);

export const PackRoundSchema = z.object({
  title: z.string().min(1).max(80),
  type: RoundTypeSchema,
  // Optional per-round timer overrides (seconds), clamped to 1..60 at
  // use-site. Which fields apply depends on `type`:
  //   classic/picture : buzzOpenSeconds (time to buzz), answerSeconds
  //                     (answer after buzz), stealSeconds (steal window)
  //   speed           : answerSeconds (the answer window)
  //   wager           : wagerSeconds (time to bet), answerSeconds (answer)
  // Unrelated fields are accepted but ignored for a given type.
  answerSeconds: z.number().int().min(1).max(60).optional(),
  buzzOpenSeconds: z.number().int().min(1).max(60).optional(),
  stealSeconds: z.number().int().min(1).max(60).optional(),
  wagerSeconds: z.number().int().min(1).max(60).optional(),
  questions: z.array(QuestionSchema).min(1).max(500),
});

export const PackSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(400),
  rounds: z.array(PackRoundSchema).min(1).max(20),
  tiebreaker: QuestionSchema.optional(),
});

export type Question = z.infer<typeof QuestionSchema>;
export type Pack = z.infer<typeof PackSchema>;
export type Media = z.infer<typeof MediaSchema>;
export type RoundType = z.infer<typeof RoundTypeSchema>;
export type PackRound = z.infer<typeof PackRoundSchema>;

// Server-side round plan produced by pack-registry.buildRounds(). An ordered
// list of rounds (with correct indices intact) plus an optional tiebreaker.
export interface RoundPlan {
  rounds: PackRound[];
  tiebreaker?: Question;
}
