import Football from "../Football";
import { FOOTBALL_PATH } from "../paths";
import { SITE_URL, metadataOf } from "../siteMetadata";
import { text } from "../texts";

export const metadata = metadataOf({
  title: text("meta.football.title"), description: text("meta.football.description"), url: `${SITE_URL}${FOOTBALL_PATH}`, hasImage: false,
});

export default function Page() {
  return <Football />;
}
