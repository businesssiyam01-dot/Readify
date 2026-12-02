import React, { useState, useEffect, useRef } from 'react';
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
  Settings,
  File,
  PanelLeft,
} from 'lucide-react';
import type { FitMode, OcrConfig, ViewMode } from '../types/pdf';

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
  onResetZoom: () => void;
  onSetFitMode: (mode: FitMode) => void;
  onRotate: () => void;
  onToggleViewMode: () => void;
  onToggleOcrMode: () => void;
  onOpenOcrSettings: () => void;
  onMenuOpenChange?: (open: boolean) => void;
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
  onResetZoom,
  onSetFitMode,
  onRotate,
  onToggleViewMode,
  onToggleOcrMode,
  onOpenOcrSettings,
  onMenuOpenChange,
  onHoverChange,
  onFocusChange,
}) => {
  const [pageInput, setPageInput] = useState(String(currentPage));
  const [ocrMenuOpen, setOcrMenuOpen] = useState(false);
  const [ocrConfig, setOcrConfig] = useState<OcrConfig | null>(null);
  const ocrAnchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  useEffect(() => {
    onMenuOpenChange?.(ocrMenuOpen);
  }, [ocrMenuOpen, onMenuOpenChange]);

  useEffect(() => {
    if (!visible && ocrMenuOpen) {
      setOcrMenuOpen(false);
    }
  }, [visible, ocrMenuOpen]);

  useEffect(() => {
    if (!ocrMenuOpen) return;

    let active = true;
    window.electronAPI
      ?.getOcrConfig()
      .then((cfg) => {
        if (active && cfg) setOcrConfig(cfg);
      })
      .catch(() => {});

    const closeIfOutside = (target: EventTarget | null) => {
      if (ocrAnchorRef.current && target instanceof Node && ocrAnchorRef.current.contains(target)) {
        return;
      }
      setOcrMenuOpen(false);
    };

    const handlePointerDown = (e: PointerEvent) => {
      closeIfOutside(e.target);
    };
    const handleContextMenu = (e: MouseEvent) => {
      closeIfOutside(e.target);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOcrMenuOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('contextmenu', handleContextMenu, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      active = false;
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('contextmenu', handleContextMenu, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [ocrMenuOpen]);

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
        className="glass-btn icon-only page-nav-btn"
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
          onBlur={() => setPageInput(String(currentPage))}
          aria-label="Page number"
        />
        <span>/ {numPages}</span>
      </form>

      <button
        className="glass-btn icon-only page-nav-btn"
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
      <button
        type="button"
        className="zoom-label-btn"
        onClick={onResetZoom}
        title="Reset Zoom to 100% (Ctrl+0)"
      >
        {Math.round(scale * 100)}%
      </button>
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

      <div className="ocr-toolbar-anchor" ref={ocrAnchorRef}>
        <button
          className={`glass-btn icon-only ${ocrMode || ocrMenuOpen ? 'active' : ''}`}
          onClick={() => {
            setOcrMenuOpen(false);
            onToggleOcrMode();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOcrMenuOpen((prev) => !prev);
          }}
          aria-label="OCR"
          aria-haspopup="menu"
          aria-expanded={ocrMenuOpen}
          title={
            ocrMode
              ? 'OCR Active — Drag to scan & copy (Esc to cancel • Right-click for Settings)'
              : 'Drag anywhere to OCR (Alt+Drag for Text • Alt or Ctrl+Shift+O to toggle • Right-click for Settings)'
          }
        >
          <ScanText size={15} />
        </button>

        {ocrMenuOpen && (
          <div className="ocr-context-menu" role="menu" aria-label="OCR options">
            <button
              type="button"
              role="menuitem"
              className="ocr-context-item"
              onClick={() => {
                setOcrMenuOpen(false);
                onOpenOcrSettings();
              }}
            >
              <Settings size={14} />
              <span>Settings</span>
              {ocrConfig && (
                <span className="ocr-context-badge">
                  {ocrConfig.mode === 'ai' ? 'Gemini AI' : 'Offline'}
                </span>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
