import { Fragment } from "react";
import type { FootballAnswer, FootballQuestion, FootballState } from "@rally/engine";
import { shortNameOf } from "./clubs";
import { gridOf, type Answered, type QuarterResult } from "./footballGrid";
import { pointsOf } from "./footballLine";
import { Mark } from "./SportParts";
import { text, timeOf, type TextId } from "./texts";
import styles from "./QuarterGrid.module.css";

type Clubs = { home: string; away: string };

const TITLES: Record<Exclude<FootballQuestion["kind"], "window">, TextId> = { win: "grid.win", first: "grid.first", goals: "grid.goals", match: "grid.match" };
const WORDS: Record<Exclude<FootballAnswer, "home" | "away">, TextId> = { level: "a.level", low: "a.low", mid: "a.mid", high: "a.high" };

const titleOf = ({ kind, from, until }: FootballQuestion) =>
  (kind === "window" ? text("grid.window", { from: timeOf(from!), to: timeOf(until!) }) : text(TITLES[kind]));

function Answer({ answers, clubs }: { answers: FootballAnswer[]; clubs: Clubs }) {
  const [answer] = answers;
  if (answers.length === 0) return <dd className={styles.void}>{text("grid.void")}</dd>;
  if (answers.length > 1) return <dd>{text("grid.both")}</dd>;
  if (answer === "home" || answer === "away") return <dd><Mark side={answer} />{shortNameOf(clubs[answer])}</dd>;
  return <dd>{text(WORDS[answer])}</dd>;
}

const Answers = ({ answered, clubs, className = "" }: { answered: Answered[]; clubs: Clubs; className?: string }) => (
  <dl className={className}>
    {answered.map(({ question, answers }) => (
      <div key={question.id} className={styles.answer} data-question={question.id}><dt>{titleOf(question)}</dt> <Answer answers={answers} clubs={clubs} /></div>
    ))}
  </dl>
);

const Tally = ({ totals, clubs }: { totals: QuarterResult["totals"]; clubs: Clubs }) => (
  <div className={styles.tally} data-tally="">
    {(["home", "away"] as const).map((side) => (
      <Fragment key={side}>
        <Mark side={side} />
        <span>{shortNameOf(clubs[side])}</span>{" "}
        {totals ? <>
          <span className={styles.goals}>
            <span aria-hidden="true">{totals[side].goal}.{totals[side].behind}</span>
            <span className="sr">{text("a11y.goals", { goals: totals[side].goal, behinds: totals[side].behind })}</span>
          </span>{" "}
          <b>{pointsOf(totals[side])}</b>{" "}
        </> : <><span className={`${styles.void} ${styles.both}`}>{text("grid.void")}</span>{" "}</>}
      </Fragment>
    ))}
  </div>
);

/** The score at the end of each quarter and the right answers, for a match that is over. */
export default function QuarterGrid({ state, clubs }: { state: FootballState; clubs: Clubs }) {
  const { quarters, whole } = gridOf(state);
  return (
    <section aria-labelledby="grid-title" className={styles.grid} data-block="grid">
      <div className={styles.head}><h2 id="grid-title">{text("grid.title")}</h2><p>{text("grid.note.past")}</p></div>
      <div className={styles.quarters}>
        {quarters.map(({ quarter, totals, answered }) => (
          <div key={quarter} className={styles.quarter} data-quarter={quarter}>
            <h3>{text("score.period", { period: quarter })}</h3>
            <Tally totals={totals} clubs={clubs} />
            <Answers answered={answered} clubs={clubs} />
          </div>
        ))}
      </div>
      <Answers className={styles.whole} answered={whole} clubs={clubs} />
    </section>
  );
}
