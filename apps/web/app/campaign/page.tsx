import Campaign from "../Campaign";
import { CAMPAIGN_PATH } from "../paths";
import { SITE_URL, metadataOf } from "../siteMetadata";
import { text } from "../texts";

export const metadata = metadataOf({
  title: text("campaign.meta.title"), description: text("campaign.meta.description"), url: `${SITE_URL}${CAMPAIGN_PATH}`,
});

export default function Page() {
  return <Campaign />;
}
