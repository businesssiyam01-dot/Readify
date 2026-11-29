import React, { useState, useEffect } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  RotateCw,
  Maximize2,
  Scan,
  ScanText,
  ScrollText,
  File,
  PanelLeft,
} from 'lucide-react';
import type { FitMode, ViewMode } from '../types/pdf';

interface FloatingToolbarProps {
  currentPage: number;
  numPages: number;
  scale: number;
  fitMode: FitMode;
  viewMode: ViewMode;
  ocrMode: boolean;
  sidebarOpen: boolean;
  visible: boolean;
  onToggleSidebar: () => void;
  onJumpPage: (page: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onSetFitMode: (mode: FitMode) => void;
  onRotate: () => void;
  onToggleViewMode: () => void;
  onToggleOcrMode: () => void;
  onHoverChange?: (hovered: boolean) => void;
  onFocusChange?: (focused: boolean) => void;
}

export const FloatingToolbar: React.FC<FloatingToolbarProps> = ({
  currentPage,
  numPages,
  scale,
  fitMode,
  viewMode,
  ocrMode,
  sidebarOpen,
  visible,
  onToggleSidebar,
  onJumpPage,
  onZoomIn,
  onZoomOut,
  onSetFitMode,
  onRotate,
  onToggleViewMode,
  onToggleOcrMode,
  onHoverChange,
  onFocusChange,
}) => {
  const [pageInput, setPageInput] = useState(String(currentPage));

  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(pageInput, 10);
    if (!Number.isNaN(parsed)) {
      const clamped = Math.max(1, Math.min(numPages, parsed));
      onJumpPage(clamped);
      setPageInput(String(clamped));
    } else {
      setPageInput(String(currentPage));
    }
  };

  return (
    <div
      className={`floating-toolbar ${visible ? '' : 'hidden'}`}
      aria-hidden={!visible}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
      onFocusCapture={() => onFocusChange?.(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onFocusChange?.(false);
        }
      }}
    >
      <button
        className={`glass-btn icon-only ${sidebarOpen ? 'active' : ''}`}
        onClick={onToggleSidebar}
        title="Toggle Sidebar (Ctrl+B)"
      >
        <PanelLeft size={16} />
      </button>

      <div className="toolbar-divider" />

      <button
        className="glass-btn icon-only"
        disabled={currentPage <= 1}
        onClick={() => onJumpPage(currentPage - 1)}
        title="Previous Page"
      >
        <ChevronLeft size={16} />
      </button>

      <form className="page-jump-form" onSubmit={handleSubmit}>
        <input
          className="page-input"
          value={pageInput}
          onChange={(e) => setPageInput(e.target.value)}
          aria-label="Page number"
        />
        <span>/ {numPages}</span>
      </form>

      <button
        className="glass-btn icon-only"
        disabled={currentPage >= numPages}
        onClick={() => onJumpPage(currentPage + 1)}
        title="Next Page"
      >
        <ChevronRight size={16} />
      </button>

      <div className="toolbar-divider" />

      <button className="glass-btn icon-only" onClick={onZoomOut} title="Zoom Out (Ctrl+-)">
        <ZoomOut size={16} />
      </button>
      <span className="zoom-label">{Math.round(scale * 100)}%</span>
      <button className="glass-btn icon-only" onClick={onZoomIn} title="Zoom In (Ctrl++)">
        <ZoomIn size={16} />
      </button>

      <div className="toolbar-divider" />

      <button
        className={`glass-btn icon-only ${fitMode === 'width' ? 'active' : ''}`}
        onClick={() => onSetFitMode('width')}
        title="Fit to Width"
      >
        <Maximize2 size={15} />
      </button>

      <button
        className={`glass-btn icon-only ${fitMode === 'page' ? 'active' : ''}`}
        onClick={() => onSetFitMode('page')}
        title="Fit Whole Page"
      >
        <Scan size={15} />
      </button>

      <button className="glass-btn icon-only" onClick={onRotate} title="Rotate 90°">
        <RotateCw size={15} />
      </button>

      <button
        className={`glass-btn icon-only ${viewMode === 'single' ? 'active' : ''}`}
        onClick={onToggleViewMode}
        title={viewMode === 'continuous' ? 'Switch to Single Page' : 'Switch to Continuous Scroll'}
      >
        {viewMode === 'continuous' ? <ScrollText size={15} /> : <File size={15} />}
      </button>

      <div className="toolbar-divider" />

      <button
        className={`glass-btn ${ocrMode ? 'active' : ''}`}
        onClick={onToggleOcrMode}
        title={
          ocrMode
            ? 'OCR Select Active (Hold Alt + Drag for Text • Tap Alt or Ctrl+Shift+O to switch)'
            : 'Switch to OCR Select (Alt • Ctrl+Shift+O • Right-Drag)'
        }
        style={{ padding: '0 10px', gap: 5 }}
      >
        <ScanText size={15} />
        <span>OCR</span>
      </button>
    </div>
  );
};
