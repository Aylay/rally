// The sponsor of a prediction. Its brand is invented: the screen says so next to its name, which is never a link.
import type { Activation } from "@rally/engine";
import { CAMPAIGN_PATH } from "./paths";
import { aroundOf, text } from "./texts";
import styles from "./Sponsor.module.css";

export const Cup = ({ className = styles.cup }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <path fill="currentColor" d="M9.2 4h5.6v1.8h1.1L18 17H6L8.1 5.8H9.2z" />
    <path fill="none" stroke="currentColor" strokeWidth="1.9" d="M17 8.2h1.3a2.9 2.9 0 010 5.8h-.4" />
    <path fill="currentColor" d="M3 18.6h18v2.2H3z" />
  </svg>
);

const Tag = () => <span className={styles.tag}>{text("sponsor.fictional")}</span>;

/** At the top of the panel. Not announced: the status of the panel says the result. */
export function SponsorBand({ activation }: { activation: Activation }) {
  const [before, brand, after] = aroundOf(activation === "win" ? "sponsor.win" : "sponsor.presented", "brand", { brand: text("sponsor.brand") });
  return (
    <p className={styles.band} data-sponsor={activation}>
      <Cup />
      <span>{before}<b>{brand}</b>{after}</span>
      <Tag />
    </p>
  );
}

/** At the top of the panel at half time, on two lines. The label comes right after the brand when it is read. */
export function SponsorHalfTime({ activation }: { activation: Activation }) {
  const brand = text("sponsor.brand");
  const [before, name, after] = activation === "win" ? aroundOf("sponsor.win", "brand", { brand }) : ["", brand, ""];
  return (
    <p className={`${styles.band} ${styles.half}`} data-sponsor={`half-${activation}`}>
      <Cup />
      <span>{text("sponsor.halfTime")}</span>
      <span className={styles.name}>{before}<b>{name}</b>{after}</span>
      <Tag />
    </p>
  );
}

/** During the break, under the result of the prediction it has presented. */
export function SponsorLine() {
  return (
    <div className={styles.line} data-sponsor="recap">
      <span className={styles.who}><Cup /><b>{text("sponsor.brand")}</b></span>
      <Tag />
      <a className={styles.results} href={CAMPAIGN_PATH}>{text("campaign.link")}</a>
    </div>
  );
}
