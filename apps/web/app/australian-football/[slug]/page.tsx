import type { Metadata } from "next";
import MatchPage from "../../MatchPage";
import { matchPathOf } from "../../paths";
import readMatch from "../../readMatch";
import { SITE_URL, metadataOf } from "../../siteMetadata";
import { text } from "../../texts";

type Props = PageProps<"/australian-football/[slug]">;

// A match can change at any moment: nothing of this page is ever kept.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params, answer = await readMatch(slug);
  const tags = { url: `${SITE_URL}${matchPathOf(slug)}`, hasImage: false };
  if (!answer) return metadataOf({ title: text("meta.football.title"), description: text("meta.football.description"), ...tags });
  const { home, away, roundName } = answer.match;
  return metadataOf({ title: text("meta.match.title", { home, away, round: roundName }), description: text("meta.match.description", { home, away }), ...tags });
}

export default async function Page({ params }: Props) {
  const { slug } = await params;
  return <MatchPage slug={slug} initial={await readMatch(slug)} />;
}
