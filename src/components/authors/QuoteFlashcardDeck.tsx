import React, { useState } from 'react';
import { AuthorFlashcard, AuthorQuote } from '../../types/author';
import { soundEngine } from '../../lib/audioEngine';
import { useReducedMotion } from 'motion/react';
import { Feather, Quote, RotateCw, ChevronLeft, ChevronRight, BookOpen, Repeat2, Check } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { reshareService } from '../../services/reshareService';
import { isUuid } from '../../lib/safeStorage';

interface QuoteFlashcardDeckProps {
  authorName: string;
  quotes: AuthorQuote[];
  flashcards: AuthorFlashcard[];
}

interface UnifiedCard {
  id: string;
  kind: 'quote' | 'flashcard';
  frontText: string;
  backTitle: string;
  backDetail: string;
  attribution: string;
}

export const QuoteFlashcardDeck: React.FC<QuoteFlashcardDeckProps> = ({
  authorName,
  quotes,
  flashcards,
}) => {
  const { user } = useAuth();
  const [cardIndex, setCardIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [reshareOpen, setReshareOpen] = useState(false);
  const [reshareCommentary, setReshareCommentary] = useState('');
  const [reshareBusy, setReshareBusy] = useState(false);
  const [resharedIds, setResharedIds] = useState<Record<string, boolean>>({});
  const [reshareError, setReshareError] = useState<string | null>(null);
  const prefersReducedMotion = useReducedMotion();

  const cards: UnifiedCard[] = [
    ...quotes.map(q => ({
      id: q.id,
      kind: 'quote' as const,
      frontText: `“${q.quoteText}”`,
      backTitle: q.speaker ? `Spoken by ${q.speaker}` : authorName,
      backDetail: q.workTitle ? `From ${q.workTitle}` : 'Archival Quotation',
      attribution: q.sourceAttribution,
    })),
    ...flashcards.map(fc => ({
      id: fc.id,
      kind: 'flashcard' as const,
      frontText: fc.frontPrompt,
      backTitle: fc.workTitle ? `Study Note · ${fc.workTitle}` : 'Literary Flashcard',
      backDetail: fc.backNote,
      attribution: fc.tags.length > 0 ? fc.tags.join(' · ') : 'Member Study Card',
    })),
  ];

  if (cards.length === 0) {
    return (
      <section className="catalog-card p-8 bg-[#FCF8F2] border-2 border-dashed border-[#A08670] text-center space-y-2">
        <Quote className="w-8 h-8 text-[#A08670] mx-auto" />
        <h3 className="font-editorial text-2xl text-[#443223]">
          No Attributed Quotations or Flashcards Yet
        </h3>
        <p className="font-sans text-xs sm:text-sm text-[#72583E] max-w-md mx-auto">
          Verified quotations and study flashcards for {authorName} will appear here once catalogued with source attribution.
        </p>
      </section>
    );
  }

  const safeIndex = cardIndex % cards.length;
  const activeCard = cards[safeIndex];

  const handleFlip = () => {
    soundEngine.playPageTurn();
    setIsFlipped(prev => !prev);
  };

  const handlePrev = () => {
    soundEngine.playClick();
    setIsFlipped(false);
    setCardIndex(prev => (prev - 1 + cards.length) % cards.length);
  };

  const handleNext = () => {
    soundEngine.playClick();
    setIsFlipped(false);
    setCardIndex(prev => (prev + 1) % cards.length);
  };

  return (
    <section
      aria-label={`Literary quote flashcards for ${authorName}`}
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="font-mono text-[10px] uppercase tracking-widest text-[#755151] font-semibold block">
            COMMONPLACE FLASHCARDS · CLICK TO REVEAL ATTRIBUTION
          </span>
          <h2 className="type-section-title text-[#443223]">
            Passages &amp; Study Cards
          </h2>
        </div>

        {cards.length > 1 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrev}
              aria-label="Previous quote card"
              className="p-1.5 rounded bg-[#FFF9F3] border-2 border-[#443223] text-[#443223] hover:bg-[#DBC4A5] shadow-[1.5px_1.5px_0px_#443223] cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-mono text-xs text-[#72583E]">
              {safeIndex + 1} / {cards.length}
            </span>
            <button
              type="button"
              onClick={handleNext}
              aria-label="Next quote card"
              className="p-1.5 rounded bg-[#FFF9F3] border-2 border-[#443223] text-[#443223] hover:bg-[#DBC4A5] shadow-[1.5px_1.5px_0px_#443223] cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Flippable Index Card */}
      <button
        type="button"
        onClick={handleFlip}
        aria-pressed={isFlipped}
        aria-label={isFlipped ? 'Show quotation front' : 'Flip card to reveal source and attribution'}
        className="w-full text-left cursor-pointer perspective-1000 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#755151] rounded-xl"
      >
        <div
          className={`relative w-full min-h-[220px] ${
            prefersReducedMotion ? '' : 'transition-transform duration-500 transform-style-3d'
          }`}
          style={{
            transformStyle: prefersReducedMotion ? 'flat' : 'preserve-3d',
            transform: !prefersReducedMotion && isFlipped ? 'rotateY(180deg)' : 'rotateY(0deg)',
          }}
        >
          {/* FRONT: Quotation / Prompt */}
          {(!prefersReducedMotion || !isFlipped) && (
            <div
              className="w-full min-h-[220px] rounded-xl border-2 border-[#443223] bg-[#FCF8F2] p-6 sm:p-8 shadow-[5px_5px_0px_#443223] flex flex-col justify-between backface-hidden"
              style={{ backfaceVisibility: 'hidden' }}
            >
              <div className="flex items-center justify-between border-b border-dashed border-[#A08670] pb-2.5">
                <span className="font-mono text-[10px] uppercase tracking-wider text-[#755151] font-semibold flex items-center gap-1.5">
                  <Feather className="w-3.5 h-3.5" />
                  <span>{activeCard.kind === 'quote' ? 'Attributed Passage' : 'Study Flashcard'}</span>
                </span>
                <span className="font-mono text-[10px] text-[#72583E] flex items-center gap-1">
                  <RotateCw className="w-3 h-3" />
                  <span>Flip for source</span>
                </span>
              </div>

              <p className="font-editorial italic text-xl sm:text-2xl text-[#2E2118] leading-snug py-4">
                {activeCard.frontText}
              </p>

              <div className="flex items-center justify-between pt-2 border-t border-dashed border-[#A08670]/60 text-[11px] font-mono text-[#72583E]">
                <span>— {authorName}</span>
                <span>Card {safeIndex + 1} of {cards.length}</span>
              </div>
            </div>
          )}

          {/* BACK: Source & Attribution */}
          {(!prefersReducedMotion || isFlipped) && (
            <div
              className={`${
                prefersReducedMotion ? 'w-full' : 'absolute inset-0 w-full h-full'
              } min-h-[220px] rounded-xl border-2 border-[#443223] bg-[#3D2A24] text-[#FAF3E8] p-6 sm:p-8 shadow-[5px_5px_0px_#443223] flex flex-col justify-between backface-hidden`}
              style={{
                backfaceVisibility: 'hidden',
                transform: prefersReducedMotion ? 'none' : 'rotateY(180deg)',
              }}
            >
              <div className="flex items-center justify-between border-b border-dashed border-[#DBC4A5]/40 pb-2.5">
                <span className="font-mono text-[10px] uppercase tracking-wider text-[#DBC4A5] flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Source &amp; Attribution</span>
                </span>
                <span className="font-mono text-[10px] text-[#DBC4A5]/80 flex items-center gap-1">
                  <RotateCw className="w-3 h-3" />
                  <span>Flip back</span>
                </span>
              </div>

              <div className="py-4 space-y-2">
                <h3 className="font-editorial text-2xl text-[#FFF9F3]">
                  {activeCard.backTitle}
                </h3>
                <p className="font-sans text-sm text-[#EAD4BA] leading-relaxed">
                  {activeCard.backDetail}
                </p>
              </div>

              <div className="pt-2 border-t border-dashed border-[#DBC4A5]/40 font-mono text-[11px] text-[#DBC4A5]">
                Source: {activeCard.attribution}
              </div>
            </div>
          )}
        </div>
      </button>

      {user && isUuid(activeCard.id) && (
        <div className="pt-1 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setReshareError(null);
                setReshareOpen(o => !o);
              }}
              disabled={Boolean(resharedIds[activeCard.id])}
              className="font-mono text-[11px] text-[#755151] hover:text-[#443223] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {resharedIds[activeCard.id] ? (
                <>
                  <Check className="w-3.5 h-3.5 text-green-700" />
                  <span>Reshared to My Corner</span>
                </>
              ) : (
                <>
                  <Repeat2 className="w-3.5 h-3.5" />
                  <span>Reshare to My Corner</span>
                </>
              )}
            </button>
          </div>

          {reshareOpen && !resharedIds[activeCard.id] && (
            <div className="p-3 bg-[#FCF8F2] border-2 border-[#443223] rounded flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                maxLength={500}
                value={reshareCommentary}
                onChange={e => setReshareCommentary(e.target.value)}
                placeholder="Optional personal note..."
                className="flex-1 px-2.5 py-1 text-xs font-sans bg-[#FFF9F3] border border-[#A08670] rounded text-[#443223]"
              />
              <button
                type="button"
                disabled={reshareBusy}
                onClick={async () => {
                  setReshareError(null);
                  setReshareBusy(true);
                  try {
                    if (activeCard.kind === 'quote') {
                      await reshareService.reshareQuote(user.id, activeCard.id, reshareCommentary);
                    } else {
                      await reshareService.reshareFlashcard(user.id, activeCard.id, reshareCommentary);
                    }
                    setResharedIds(prev => ({ ...prev, [activeCard.id]: true }));
                    setReshareCommentary('');
                    setReshareOpen(false);
                  } catch (err: any) {
                    setReshareError(err?.message || 'Could not reshare.');
                  } finally {
                    setReshareBusy(false);
                  }
                }}
                className="btn-primary text-xs py-1 px-3 cursor-pointer disabled:opacity-50"
              >
                {reshareBusy ? 'Saving...' : 'Confirm Reshare'}
              </button>
            </div>
          )}
          {reshareError && <p className="text-[11px] font-sans text-[#784743]">{reshareError}</p>}
        </div>
      )}
    </section>
  );
};
