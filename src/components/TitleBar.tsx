import React from 'react';
import { Search } from 'lucide-react';

interface TitleBarProps {
  fileName: string | null;
  hasDocument: boolean;
  onToggleSearch: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  fileName,
  hasDocument,
  onToggleSearch,
}) => {
  return (
    <header className={`titlebar ${hasDocument ? 'has-doc' : ''}`}>
      <div className="titlebar-section titlebar-left" />

      {fileName && (
        <div className="titlebar-center">
          <div className="doc-title-chip" title={fileName}>
            {fileName}
          </div>
        </div>
      )}

      <div className="titlebar-section titlebar-right">
        {hasDocument && (
          <button
            className="glass-btn"
            onClick={onToggleSearch}
            title="Find in Document (Ctrl+F)"
          >
            <Search size={15} />
            <span>Search</span>
          </button>
        )}
      </div>
    </header>
  );
};
