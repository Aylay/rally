import Basketball from "../../Basketball";
import { GAME_PATH } from "../../paths";
import { SITE_URL, metadataOf } from "../../siteMetadata";
import { text } from "../../texts";

export const metadata = metadataOf({
  title: text("meta.replay.title"), description: text("meta.replay.description"), url: `${SITE_URL}${GAME_PATH}`,
});

export default function Page() {
  return <Basketball />;
}
