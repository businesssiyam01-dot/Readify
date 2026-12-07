import React, { useEffect, useRef } from 'react';
import { Search, ChevronUp, ChevronDown, Loader2, ScanText, X } from 'lucide-react';

interface SearchBarProps {
  query: string;
  onChangeQuery: (q: string) => void;
  matchCount: number;
  activeIndex: number;
  isSearching?: boolean;
  ocrSearchEnabled?: boolean;
  ocrProgress?: { scanned: number; total: number } | null;
  usedOcrSearch?: boolean;
  ocrError?: string | null;
  focusTrigger?: number;
  onPrev: () => void;
  onNext: () => void;
  onToggleOcrSearch?: () => void;
  onClose: () => void;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  query,
  onChangeQuery,
  matchCount,
  activeIndex,
  isSearching = false,
  ocrSearchEnabled = false,
  ocrProgress = null,
  usedOcrSearch = false,
  ocrError = null,
  focusTrigger = 0,
  onPrev,
  onNext,
  onToggleOcrSearch,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusTrigger]);

  return (
    <div className="search-hud">
      <Search size={13} className="search-hud-icon" />
      <input
        ref={inputRef}
        className="search-input"
        placeholder="Find in PDF..."
        value={query}
        onChange={(e) => onChangeQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.shiftKey ? onPrev() : onNext();
          } else if (e.key === 'Escape') {
            onClose();
          }
        }}
      />
      {query.trim() && (
        <div className="search-status-wrap">
          {ocrProgress ? (
            <span className="search-ocr-status" title="Searching scanned pages with OCR">
              <Loader2 size={11} className="ocr-toast-spin" />
              <span>
                {matchCount > 0
                  ? `${activeIndex + 1} / ${matchCount} · OCR ${ocrProgress.scanned}/${ocrProgress.total}`
                  : `OCR ${ocrProgress.scanned}/${ocrProgress.total}…`}
              </span>
            </span>
          ) : isSearching ? (
            <span className="search-count">
              {matchCount > 0 ? `${activeIndex + 1} / ${matchCount}…` : 'Searching...'}
            </span>
          ) : (
            <>
              {usedOcrSearch && !ocrError && (
                <span className="search-ocr-tag" title="OCR results included">
                  OCR
                </span>
              )}
              <span className="search-count">
                {matchCount > 0 ? `${activeIndex + 1} / ${matchCount}` : '0 matches'}
              </span>
              {ocrError && (
                <span className="search-scanned-badge" title={ocrError}>
                  {ocrError}
                </span>
              )}
            </>
          )}
        </div>
      )}
      {onToggleOcrSearch && (
        <button
          type="button"
          className={`search-ocr-btn ${ocrSearchEnabled ? 'active' : 'off'}`}
          onClick={onToggleOcrSearch}
          aria-pressed={ocrSearchEnabled}
          title={
            ocrProgress
              ? 'Stop OCR search'
              : ocrSearchEnabled
                ? 'OCR search enabled (click to turn off)'
                : 'Enable OCR search for scanned pages & images'
          }
        >
          <ScanText size={12} />
          <span>{ocrProgress ? 'Stop OCR' : 'OCR'}</span>
        </button>
      )}
      <button
        className="glass-btn icon-only"
        disabled={matchCount === 0}
        onClick={onPrev}
        title="Previous Match"
      >
        <ChevronUp size={14} />
      </button>
      <button
        className="glass-btn icon-only"
        disabled={matchCount === 0}
        onClick={onNext}
        title="Next Match"
      >
        <ChevronDown size={14} />
      </button>
      <button className="glass-btn icon-only" onClick={onClose} title="Close Search">
        <X size={14} />
      </button>
    </div>
  );
};
