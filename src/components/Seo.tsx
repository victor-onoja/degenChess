import Head from "next/head";

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://test.awaychess.com";
const TITLE = "Away Chess - every piece has skin in the game";
const DESCRIPTION =
  "Chess where each piece carries a share of your stake. Take one, and its share is yours, settled instantly on Monad. One passkey tap to start: no wallet, no seed phrase.";

export function Seo({ title }: { title?: string }) {
  const fullTitle = title ? `${title} | Away Chess` : TITLE;
  return (
    <Head>
      <title>{fullTitle}</title>
      <meta name="description" content={DESCRIPTION} />
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
      <meta name="theme-color" content="#060908" />
      <link rel="canonical" href={SITE} />
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <link rel="icon" href="/favicon.png" type="image/png" sizes="64x64" />
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      <link rel="manifest" href="/manifest.webmanifest" />
      <meta name="apple-mobile-web-app-capable" content="yes" />
      <meta name="mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      <meta name="apple-mobile-web-app-title" content="Away Chess" />

      <meta property="og:type" content="website" />
      <meta property="og:site_name" content="Away Chess" />
      <meta property="og:url" content={SITE} />
      <meta property="og:title" content={fullTitle} />
      <meta property="og:description" content={DESCRIPTION} />
      <meta property="og:image" content={`${SITE}/og.png`} />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={fullTitle} />
      <meta name="twitter:description" content={DESCRIPTION} />
      <meta name="twitter:image" content={`${SITE}/og.png`} />
    </Head>
  );
}
