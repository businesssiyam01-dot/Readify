import React, { useEffect, useRef } from 'react';
import { Search, ChevronUp, ChevronDown, X } from 'lucide-react';

interface SearchBarProps {
  query: string;
  onChangeQuery: (q: string) => void;
  matchCount: number;
  activeIndex: number;
  isSearching?: boolean;
  focusTrigger?: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  query,
  onChangeQuery,
  matchCount,
  activeIndex,
  isSearching = false,
  focusTrigger = 0,
  onPrev,
  onNext,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusTrigger]);

  return (
    <div className="search-hud">
      <Search size={15} className="search-hud-icon" />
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
      <span className="search-count">
        {query.trim()
          ? isSearching
            ? 'Searching...'
            : matchCount > 0
              ? `${activeIndex + 1} / ${matchCount}`
              : '0 matches'
          : ''}
      </span>
      <button
        className="glass-btn icon-only"
        disabled={matchCount === 0}
        onClick={onPrev}
        title="Previous Match"
      >
        <ChevronUp size={15} />
      </button>
      <button
        className="glass-btn icon-only"
        disabled={matchCount === 0}
        onClick={onNext}
        title="Next Match"
      >
        <ChevronDown size={15} />
      </button>
      <button className="glass-btn icon-only" onClick={onClose} title="Close Search">
        <X size={15} />
      </button>
    </div>
  );
};
