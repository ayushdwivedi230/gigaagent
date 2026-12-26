import { memo, useEffect, useRef, useState } from 'react';
import type { SuggestionItem } from '@shared/types';
import { Markdown } from './Markdown';
import { Icon } from './Icon';

interface Props {
  answer: SuggestionItem;
  saved: boolean;
  recording: boolean;
  paused: boolean;
  previous?: SuggestionItem;
  next?: SuggestionItem;
  onBack: () => void;
  onSelect: (answer: SuggestionItem) => void;
  onSave: (answer: SuggestionItem) => void;
  scrollPositions: Map<string, number>;
}

export const FullAnswerReader = memo(function FullAnswerReader({ answer, saved, recording, paused, previous, next, onBack, onSelect, onSave, scrollPositions }: Props) {
  const viewport = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (viewport.current) viewport.current.scrollTop = scrollPositions.get(answer.id) ?? 0;
    setCopied(false);
  }, [answer.id, scrollPositions]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(answer.content); setCopied(true); } catch { setCopied(false); }
  };
  return <main className="full-answer-reader" aria-label="Answer Reader">
    <header className="full-answer-reader__header">
      <button type="button" className="btn btn--sm" onClick={onBack} aria-keyshortcuts="9">Back to Workspace <kbd>9</kbd></button>
      <span className="full-answer-reader__status" role="status">{recording ? paused ? 'Listening paused' : 'Recording' : 'Not recording'}</span>
    </header>
    <article ref={viewport} className="full-answer-reader__viewport" tabIndex={0} onScroll={event => scrollPositions.set(answer.id, event.currentTarget.scrollTop)} aria-label="Complete response">
      <header className="answer-reader__question"><span>Question</span><h1>{answer.question || answer.title}</h1></header>
      <div className="answer-reader__response"><Markdown source={answer.content} /></div>
    </article>
    <footer className="full-answer-reader__footer">
      <button type="button" className="btn btn--sm btn--ghost" disabled={!previous} onClick={() => previous && onSelect(previous)}>Previous</button>
      <button type="button" className="btn btn--sm btn--ghost" disabled={!next} onClick={() => next && onSelect(next)}>Next</button>
      <button type="button" className="btn btn--sm btn--ghost" onClick={() => void copy()}><Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? 'Copied' : 'Copy'}</button>
      <button type="button" className="btn btn--sm btn--ghost" disabled={saved} onClick={() => onSave(answer)}>{saved ? 'Saved' : 'Save'}</button>
    </footer>
  </main>;
});
