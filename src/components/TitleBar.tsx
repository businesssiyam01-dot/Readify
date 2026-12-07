import React from 'react';
import { FileDown, Save, Search } from 'lucide-react';

interface TitleBarProps {
  fileName: string | null;
  hasDocument: boolean;
  hasUnsavedChanges?: boolean;
  isSaving?: boolean;
  onSave?: () => void;
  onSaveAs?: () => void;
  onToggleSearch: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  fileName,
  hasDocument,
  hasUnsavedChanges = false,
  isSaving = false,
  onSave,
  onSaveAs,
  onToggleSearch,
}) => {
  return (
    <header className={`titlebar ${hasDocument ? 'has-doc' : ''}`}>
      <div className="titlebar-section titlebar-left" />

      {fileName && (
        <div className="titlebar-center">
          <div className="doc-title-chip" title={hasUnsavedChanges ? `${fileName} (Unsaved changes)` : fileName}>
            <span className="doc-title-text">{fileName}</span>
            {hasUnsavedChanges && <span className="doc-unsaved-dot" aria-label="Unsaved changes" />}
          </div>
        </div>
      )}

      <div className="titlebar-section titlebar-right">
        {hasDocument && (
          <>
            {onSave && (
              <button
                type="button"
                className={`glass-btn titlebar-save-btn ${hasUnsavedChanges ? 'has-changes' : ''}`}
                onClick={onSave}
                disabled={isSaving}
                title="Save PDF with Highlights & Markings (Ctrl+S)"
              >
                <Save size={14} />
                <span>{isSaving ? 'Saving...' : 'Save'}</span>
                {hasUnsavedChanges && !isSaving && (
                  <span className="save-indicator-dot" aria-hidden="true" />
                )}
              </button>
            )}
            {onSaveAs && (
              <button
                type="button"
                className="glass-btn icon-only"
                onClick={onSaveAs}
                disabled={isSaving}
                title="Save As... (Ctrl+Shift+S)"
                aria-label="Save PDF As"
              >
                <FileDown size={15} />
              </button>
            )}
            <button
              type="button"
              className="glass-btn"
              onClick={onToggleSearch}
              title="Find in Document (Ctrl+F)"
            >
              <Search size={15} />
              <span>Search</span>
            </button>
          </>
        )}
      </div>
    </header>
  );
};
