"use client";
import { useId } from "react";
import Footer from "./Footer";
import { GAME_PATH } from "./paths";
import { Cup } from "./Sponsor";
import { dateOf, numberOf, rateOf, useStats, type Stats } from "./stats";
import { text, type TextId } from "./texts";
import styles from "./Campaign.module.css";

const METHOD: TextId[] = ["campaign.method.1", "campaign.method.2", "campaign.method.3", "campaign.method.4", "campaign.method.5"];

const picksOf = (n: number) => text(n === 1 ? "campaign.pick" : "campaign.picks", { n: numberOf(n) });
const playerViewsOf = (n: number) => text(n === 1 ? "campaign.playerView" : "campaign.playerViews", { n: numberOf(n) });

/** `value`: null when there is nothing to divide by. `none` then says why. */
function Tile({ title, value, none, detail }: { title: TextId; value: string | null; none?: TextId; detail: string }) {
  return (
    <div>
      <dt>{text(title)}</dt>
      <dd>
        <b className={value === null ? styles.nothing : undefined}>{value ?? (none && text(none))}</b>
        <span>{detail}</span>
      </dd>
    </div>
  );
}

function Tiles({ views, players, entries, correct }: Stats["total"]) {
  return (
    <dl className={styles.tiles}>
      <Tile title="campaign.views" value={numberOf(views)} detail={text("campaign.views.detail")} />
      <Tile title="campaign.rate" value={rateOf(entries, players)} none="campaign.noPlayers"
            detail={text("campaign.rate.detail", { picks: picksOf(entries), playerViews: playerViewsOf(players) })} />
      <Tile title="campaign.correct" value={rateOf(correct, entries)} none="campaign.noPicks"
            detail={text("campaign.correct.detail", { correct: numberOf(correct), picks: picksOf(entries) })} />
    </dl>
  );
}

const RateCell = ({ value, none }: { value: string | null; none: TextId }) =>
  <td className={value === null ? styles.none : undefined}>{value ?? text(none)}</td>;

function Days({ days }: { days: Stats["days"] }) {
  const titleId = useId();
  return (
    <section className={styles.days}>
      <div className={styles.head}>
        <h2 id={titleId}>{text("campaign.days")}</h2>
        <span>{text("campaign.days.note")}</span>
      </div>
      <table aria-labelledby={titleId}>
        <thead>
          <tr>
            <th scope="col">{text("campaign.day")}</th>
            <th scope="col">{text("campaign.views")}</th>
            <th scope="col">{text("campaign.rate")}</th>
            <th scope="col">{text("campaign.correct")}</th>
          </tr>
        </thead>
        <tbody>
          {days.map(({ day, views, players, entries, correct }) => (
            <tr key={day}>
              <th scope="row">{dateOf(day)}</th>
              <td>{numberOf(views)}</td>
              <RateCell value={rateOf(entries, players)} none="campaign.noPlayers" />
              <RateCell value={rateOf(correct, entries)} none="campaign.noPicks" />
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** The real numbers of the sponsor, and how they are counted. Its brand is invented: the page says so next to its name. */
export default function Campaign() {
  const state = useStats();
  const stats = typeof state === "object" ? state : null;
  const message: TextId | null = state === "loading" ? "campaign.loading" : state === "error" ? "campaign.error"
    : state === null ? "campaign.empty" : null;
  return (
    <>
      <header className={styles.header}>
        <a className={styles.home} href={GAME_PATH}>{text("header.name")}</a>
        <span className={styles.replay}>{text("header.replay")}</span>
        <a className={styles.back} href={GAME_PATH}>{text("campaign.back")}</a>
      </header>
      <main>
        <div className={styles.hero}>
          <div className={styles.brand} data-sponsor="campaign">
            <Cup className={styles.cup} />
            <b>{text("sponsor.brand")}</b>
            <span>{text("sponsor.fictional")}</span>
          </div>
          <h1>{text("campaign.title")}</h1>
          <p>{text("campaign.intro", { brand: text("sponsor.brand") })}</p>
          <p className={styles.scope}>{text("campaign.scope")}</p>
        </div>
        {/* Always rendered, so that a change is announced. */}
        <p role="status" className={message ? styles.message : undefined}>{message && text(message)}</p>
        {stats && <Tiles {...stats.total} />}
        <div className={styles.columns}>
          {stats && <Days days={stats.days} />}
          <section className={styles.method}>
            <div className={styles.head}><h2>{text("campaign.method")}</h2></div>
            <ul>{METHOD.map((id) => <li key={id}>{text(id)}</li>)}</ul>
          </section>
        </div>
      </main>
      <Footer page="campaign" />
    </>
  );
}
