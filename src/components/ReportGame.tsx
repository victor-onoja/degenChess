import { useEffect, useState } from "react";
import { toast } from "react-toastify";
import { CHAIN, CONTRACT_ADDRESS } from "../config";
import { useDegenAccount } from "../lib/account";
import { REPORT_NOTE_MAX, REPORT_REASONS, reportMessage, type ReportReason } from "../lib/fairPlay";
import { Sheet } from "./Sheet";

const sentKey = (gameId: bigint) => `awaychess.reported.${CHAIN.id}:${CONTRACT_ADDRESS.toLowerCase()}:${gameId}`;

/** After a game, either player can ask for a fair-play review of it. A person reads every report. */
export function ReportGame({ gameId }: { gameId: bigint }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    try {
      setSent(localStorage.getItem(sentKey(gameId)) === "1");
    } catch {}
  }, [gameId]);

  if (sent) return <p className="soft text-center text-xs">Reported. A person will look at this game.</p>;
  return (
    <>
      <button type="button" className="link mx-auto text-sm" onClick={() => setOpen(true)}>
        Report a fair-play concern
      </button>
      {open && (
        <ReportForm
          gameId={gameId}
          onClose={() => setOpen(false)}
          onSent={() => {
            try {
              localStorage.setItem(sentKey(gameId), "1");
            } catch {}
            setSent(true);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function ReportForm({ gameId, onClose, onSent }: { gameId: bigint; onClose: () => void; onSent: () => void }) {
  const { signGame, signNote } = useDegenAccount();
  const [reason, setReason] = useState<ReportReason>("engine");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);

  async function send() {
    setSending(true);
    try {
      const issuedAt = new Date().toISOString();
      const text = note.trim();
      const message = reportMessage(CHAIN.id, CONTRACT_ADDRESS, gameId.toString(), reason, text, issuedAt);
      // The game key signs without a prompt; once locked, the passkey signs instead.
      const signature = (await signGame(message)) ?? (await signNote(() => message)).signature;
      const res = await fetch("/api/report", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ game: gameId.toString(), reason, note: text, issuedAt, signature }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok || res.status === 409) {
        if (!res.ok) toast.info(body?.error ?? "Already reported.");
        return onSent();
      }
      toast.error(body?.error ?? "Couldn't send that just now. Try again.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't send that just now. Try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <Sheet labelledBy="report-title" onClose={onClose}>
      <div className="flex items-start justify-between gap-4">
        <h2 id="report-title" className="text-lg font-bold">
          Report this game
        </h2>
        <button className="link min-h-[44px] px-2 text-sm" onClick={onClose}>
          Close
        </button>
      </div>
      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="rank mb-4" role="group" aria-label="What concerns you">
          {(Object.keys(REPORT_REASONS) as ReportReason[]).map((r) => (
            <button type="button" key={r} className="rank__square" aria-pressed={reason === r} onClick={() => setReason(r)}>
              {REPORT_REASONS[r]}
            </button>
          ))}
        </div>
        <label htmlFor="report-note" className="field-label">
          Anything to add? (optional)
        </label>
        <textarea id="report-note" className="min-h-[6rem] w-full p-3" value={note} onChange={(e) => setNote(e.target.value.slice(0, REPORT_NOTE_MAX))} />
        <button type="submit" className="act mt-4 w-full" disabled={sending}>
          {sending ? "Sending..." : "Send report"}
        </button>
        <p className="soft mt-2 text-xs">A person reviews the game. Your opponent isn&apos;t told.</p>
      </form>
    </Sheet>
  );
}
