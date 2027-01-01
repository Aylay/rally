"use client";
import { Fragment, type ReactNode } from "react";
import { SEED_EVENTS, applyEvent, blankState } from "@rally/engine";
import { shortNameOf } from "./clubs";
import Footer from "./Footer";
import { pointsOf, type LeadLine } from "./footballLine";
import { isPlayable, useFootball, type LiveMatch, type LiveScore } from "./live";
import { FOOTBALL_PATH, GAME_PATH, HOME_PATH, matchPathOf } from "./paths";
import { MONTHS, WEEKDAYS } from "./stats";
import Strip from "./Strip";
import { text, timeOf, type TextId } from "./texts";
import { leadOf, shareOf } from "./timeline";
import useFootballLine from "./useFootballLine";
import styles from "./Home.module.css";

const MINUTE_MS = 60_000;
const BREAKS: TextId[] = ["clock.break.1", "clock.break.2", "clock.break.3"];

/** The whole real match: it depends on nothing. */
function basketballLine(): LeadLine {
  const state = blankState("");
  return {
    scale: 18,
    segments: SEED_EVENTS.map((event) => {
      applyEvent(state, event);
      return { from: shareOf(event.sequence - 1), to: shareOf(event.sequence), lead: leadOf(state) };
    }),
  };
}
const BASKETBALL_LINE = basketballLine();

/** Wed 17 Mar, 9:30 am. On the clock of the visitor. */
function localTimeOf(ms: number): string {
  const date = new Date(ms), hours = date.getHours(), minutes = String(date.getMinutes()).padStart(2, "0");
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}, ${hours % 12 || 12}:${minutes} ${hours < 12 ? "am" : "pm"}`;
}

/** Where the match is, as last received. */
function Moment({ score: { phase, quarter, clock } }: { score: LiveScore }) {
  if (phase !== "playing") return text(phase === "break" ? BREAKS[quarter - 1] ?? "clock.extra" : "clock.extra");
  return <>
    <span aria-hidden="true">{text("score.period", { period: quarter })} {timeOf(clock)}</span>
    <span className="sr">{text("a11y.clock", { clock: timeOf(clock), period: quarter })}</span>
  </>;
}

const Score = ({ match, totals }: { match: LiveMatch; totals: LiveScore["totals"] }) => (
  <div className={styles.duel}>
    {(["home", "away"] as const).map((side) => (
      <Fragment key={side}>
        <span className={styles.team}>
          <span className={`${styles.mark} ${side === "home" ? styles.circle : styles.square}`} aria-hidden="true" />
          {shortNameOf(match[side])}
        </span>
        {" "}
        <span className={styles.points}>{pointsOf(totals[side])}</span>
      </Fragment>
    ))}
  </div>
);

type Card = { chip: TextId | null; aside?: ReactNode; what: ReactNode; cta: { label: TextId; href: string } | null };

/** What the card of football says. The time of the match is only known in the browser, like everything but the loading. */
function footballCardOf({ status, serverNow, match }: ReturnType<typeof useFootball>["football"]): Card {
  if (status === "loading") return { chip: null, what: text("home.loading"), cta: null };
  if (status === "none" || status === "down" || !match) {
    const isDown = status !== "none";
    return { chip: isDown ? "state.down" : "state.none", what: text(isDown ? "home.down" : "home.none"), cta: { label: "home.none.cta", href: FOOTBALL_PATH } };
  }
  const { home, away, startAt, players, score } = match;
  const name = text("match.name", { home, away });
  if (status === "next" || status === "postponed") {
    return {
      chip: "state.next", what: <>{name}<span className={styles.note}>{text("time.yours", { time: localTimeOf(startAt) })}</span></>,
      cta: { label: "home.next.cta", href: FOOTBALL_PATH },
    };
  }

  const href = matchPathOf(match.slug);
  const playing = players > 0 && <span className={styles.note}>{text("line.playing", { count: players })}</span>;
  if (status === "open" || !score) { // it has not started
    const minutes = Math.ceil((startAt - serverNow) / MINUTE_MS);
    return {
      chip: status === "open" ? "state.open" : "state.hold",
      aside: status === "open" && minutes > 0 ? text("home.starts", { minutes }) : text("before.late"),
      what: <>{name}{playing}</>, cta: { label: "home.live.cta", href },
    };
  }
  const what = <><Score match={match} totals={score.totals} />{playing}</>;
  if (status === "checking") return { chip: "state.final", what, cta: { label: "home.next.cta", href } };
  return { chip: status === "live" ? "state.live" : "state.hold", aside: <Moment score={score} />, what, cta: { label: "home.live.cta", href } };
}

const FootballPicto = () => (
  <svg className={styles.picto} viewBox="0 0 100 100" aria-hidden="true">
    <g transform="rotate(-38 50 50)"><path d="M6 50C16 24 36 19 50 19s34 5 44 31C84 76 64 81 50 81S16 76 6 50z" /><path d="M6 50h22M72 50h22M34 50h32M38 43v14M46 43v14M54 43v14M62 43v14" /></g>
  </svg>
);
const BasketballPicto = () => (
  <svg className={styles.picto} viewBox="0 0 100 100" aria-hidden="true">
    <g transform="rotate(-18 50 50)"><circle cx="50" cy="50" r="40" /><path d="M10 50h80M50 10v80M22 21.5c15 15 15 42 0 57M78 21.5c-15 15-15 42 0 57" /></g>
  </svg>
);

type SportProps = Card & { sport: "football" | "basketball"; isInk: boolean; title: TextId; picto: ReactNode; line: LeadLine | null };

/** `isInk`: it can be played now, so it stands out. */
const Sport = ({ sport, isInk, chip, aside, title, picto, what, cta, line }: SportProps) => (
  <section className={`${styles.sport} ${isInk ? styles.ink : ""}`} data-sport={sport} data-ink={isInk || undefined}>
    <div className={styles.chips}>
      {chip && <span className={`${styles.chip} ${chip === "state.live" ? styles.live : ""}`} data-chip="">{text(chip)}</span>}
      {aside && <span>{aside}</span>}
    </div>
    <h2>{text(title)}</h2>
    {picto}
    <div className={styles.what}>{what}</div>
    {cta && <a className={styles.cta} href={cta.href}>{text(cta.label)}</a>}
    <Strip line={line} />
  </section>
);

/** The page to pick a sport. Basketball can always be played, whatever happens to football. */
export default function Home() {
  const { football, isFirst } = useFootball();
  const { status, match } = football;
  const line = useFootballLine(status === "live" || status === "hold" || status === "checking" ? match : null);
  const isFootballInk = isPlayable(status);

  const cards = [
    <Sport key="basketball" sport="basketball" isInk={!isFootballInk} chip="header.replay" title="sport.basketball" picto={<BasketballPicto />}
           what={<>
             {text("home.replay.match")}
             <span className={styles.note}>{text("home.replay.game")}</span>
             <span className={styles.note}>{text("home.replay.note")}</span>
           </>}
           cta={{ label: "home.replay.cta", href: GAME_PATH }} line={BASKETBALL_LINE} />,
    <Sport key="football" sport="football" isInk={isFootballInk} title="sport.football" picto={<FootballPicto />} {...footballCardOf(football)} line={line} />,
  ];
  return (
    <>
      <header className={styles.header}>
        <a className={styles.word} href={HOME_PATH} aria-label={text("site.home")} aria-current="page">{text("header.name")}</a>
      </header>
      <main>
        <div className={styles.intro}>
          <h1>{text("home.title")}</h1>
          <p>{text("home.intro")}</p>
        </div>
        {/* The order on screen is the one of the page. With the keys, a link that moves keeps the focus. */}
        <div className={styles.sports}>{isFirst ? cards.reverse() : cards}</div>
      </main>
      <Footer page="home" />
    </>
  );
}
