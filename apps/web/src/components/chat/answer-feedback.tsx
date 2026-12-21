import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import type { ChatFeedback } from '@yacrag/shared';
import { useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { qk } from '@/lib/queries';

const M = defineMessages({
  de: {
    up: 'Hilfreiche Antwort',
    down: 'Nicht hilfreich',
    why: 'Was war falsch oder fehlte? (optional)',
    send: 'Senden',
    skip: 'Schließen',
    thanks: 'Danke für die Rückmeldung',
    failed: 'Bewertung konnte nicht gespeichert werden',
  },
  en: {
    up: 'Helpful answer',
    down: 'Not helpful',
    why: 'What was wrong or missing? (optional)',
    send: 'Send',
    skip: 'Close',
    thanks: 'Thanks for the feedback',
    failed: 'Could not save the rating',
  },
});

/** Thumbs up/down on one answer; thumbs down asks for an optional comment. A second click takes the rating back. */
export function AnswerFeedback({
  chatId,
  messageId,
  value,
}: {
  chatId: string;
  messageId: string;
  value: ChatFeedback | null;
}) {
  const t = useT(M);
  const qc = useQueryClient();
  const toast = useToast();
  const [rating, setRating] = useState<ChatFeedback['rating'] | null>(value?.rating ?? null);
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState(value?.comment ?? '');

  const save = async (next: ChatFeedback['rating'] | null, text: string | null = null) => {
    const before = rating;
    setRating(next);
    try {
      await api(`/api/chats/${chatId}/messages/${messageId}/feedback`, {
        method: 'PUT',
        body: { rating: next, comment: text },
      });
      await qc.invalidateQueries({ queryKey: qk.chat(chatId) });
      return true;
    } catch (e) {
      setRating(before);
      toast.error(e, t.failed);
      return false;
    }
  };

  return (
    <>
      <button
        type="button"
        className={`ib ${rating === 'up' ? 'on' : ''}`}
        title={t.up}
        aria-label={t.up}
        aria-pressed={rating === 'up'}
        onClick={() => {
          setAsking(false);
          void save(rating === 'up' ? null : 'up');
        }}
      >
        <ThumbsUp className="i" />
      </button>
      <button
        type="button"
        className={`ib ${rating === 'down' ? 'on' : ''}`}
        title={t.down}
        aria-label={t.down}
        aria-pressed={rating === 'down'}
        onClick={() => {
          if (rating === 'down') {
            setAsking(false);
            void save(null);
          } else {
            setAsking(true);
            void save('down');
          }
        }}
      >
        <ThumbsDown className="i" />
      </button>
      {asking ? (
        <form
          className="row"
          style={{ gap: 6, flexBasis: '100%', marginTop: 4 }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (await save('down', comment.trim() || null)) {
              setAsking(false);
              toast.ok(t.thanks);
            }
          }}
        >
          <input
            className="input"
            style={{ flex: 1 }}
            maxLength={1000}
            placeholder={t.why}
            aria-label={t.why}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            autoFocus
          />
          <button type="submit" className="btn sm pri">
            {t.send}
          </button>
          <button type="button" className="btn sm" onClick={() => setAsking(false)}>
            {t.skip}
          </button>
        </form>
      ) : null}
    </>
  );
}
