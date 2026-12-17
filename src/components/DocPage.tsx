import Link from "next/link";
import type { ReactNode } from "react";
import { ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { CONTACT_EMAIL, DISCORD_URL, IS_MAINNET, OPERATOR } from "../config";
import { AccountBar } from "./AccountBar";
import { FeedbackLink } from "./Feedback";
import { Seo } from "./Seo";
import { Wordmark } from "./Wordmark";

export interface DocSection {
  title: string;
  body: ReactNode[];
}

/** A plain reading page: the terms, the privacy notice. */
export function DocPage({ title, lead, updated, sections }: { title: string; lead: ReactNode; updated: string; sections: DocSection[] }) {
  return (
    <div className="mx-auto max-w-[1240px] px-5 pb-24 sm:px-10">
      <Seo title={title} />
      <header className="flex items-center justify-between gap-4 py-4 sm:py-6">
        <Link href="/" aria-label="Away Chess home">
          <Wordmark compact />
        </Link>
        <AccountBar />
      </header>
      <main className="mt-8 max-w-2xl">
        <h1 className="heading">{title}</h1>
        <p className="soft mt-1 text-sm">Last updated {updated}</p>
        <p className="lead mb-8 mt-3">{lead}</p>
        {!IS_MAINNET && (
          <p className="mb-8 text-sm" style={{ color: "var(--gold)" }}>
            This is the test site: it runs on Monad testnet with test dollars, which have no value.
          </p>
        )}
        {sections.map((s) => (
          <section key={s.title} className="mb-6">
            <h2 className="panel-title">{s.title}</h2>
            {s.body.map((p, i) => (
              <p key={i} className="mt-2">
                {p}
              </p>
            ))}
          </section>
        ))}
        <p className="soft mt-10 text-sm">
          <Link className="link" href="/terms">
            Terms
          </Link>{" "}
          ·{" "}
          <Link className="link" href="/privacy">
            Privacy
          </Link>{" "}
          ·{" "}
          <Link className="link" href="/fair-play">
            Fair play
          </Link>
        </p>
      </main>
      <ToastContainer position="bottom-right" theme="dark" />
    </div>
  );
}

/** Who runs Away Chess and how to reach them. */
export function Contact() {
  return (
    <>
      {OPERATOR ? `Away Chess is run by ${OPERATOR}. ` : ""}
      {CONTACT_EMAIL ? (
        <>
          Write to{" "}
          <a className="link" href={`mailto:${CONTACT_EMAIL}`}>
            {CONTACT_EMAIL}
          </a>
          , use the <FeedbackLink>feedback form</FeedbackLink>
        </>
      ) : (
        <>
          Use the <FeedbackLink>feedback form</FeedbackLink>
        </>
      )}
      {DISCORD_URL ? (
        <>
          {" "}
          or ask in our{" "}
          <a className="link" href={DISCORD_URL} target="_blank" rel="noreferrer">
            Discord
          </a>
        </>
      ) : null}
      .
    </>
  );
}
