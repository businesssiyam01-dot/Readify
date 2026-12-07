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
  Highlighter,
  PenTool,
  Eraser,
  Undo2,
  Redo2,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type {
  AnnotationTool,
  FitMode,
  HighlighterMode,
  OcrConfig,
  ViewMode,
} from '../types/pdf';
import {
  HIGHLIGHTER_COLORS,
  HIGHLIGHTER_WIDTHS,
  MARKER_COLORS,
  MARKER_WIDTHS,
} from '../utils/annotations';

interface FloatingToolbarProps {
  currentPage: number;
  numPages: number;
  scale: number;
  fitMode: FitMode;
  viewMode: ViewMode;
  ocrMode: boolean;
  sidebarOpen: boolean;
  visible: boolean;
  activeTool: AnnotationTool;
  highlighterMode: HighlighterMode;
  highlighterColor: string;
  highlighterWidth: number;
  markerColor: string;
  markerWidth: number;
  canUndo: boolean;
  canRedo: boolean;
  hasPageAnnotations: boolean;
  onSelectTool: (tool: AnnotationTool) => void;
  onChangeHighlighterMode: (mode: HighlighterMode) => void;
  onChangeHighlighterColor: (color: string) => void;
  onChangeHighlighterWidth: (width: number) => void;
  onChangeMarkerColor: (color: string) => void;
  onChangeMarkerWidth: (width: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClearPageAnnotations: () => void;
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
  activeTool,
  highlighterMode,
  highlighterColor,
  highlighterWidth,
  markerColor,
  markerWidth,
  canUndo,
  canRedo,
  hasPageAnnotations,
  onSelectTool,
  onChangeHighlighterMode,
  onChangeHighlighterColor,
  onChangeHighlighterWidth,
  onChangeMarkerColor,
  onChangeMarkerWidth,
  onUndo,
  onRedo,
  onClearPageAnnotations,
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
      className={`floating-toolbar-wrap ${visible ? '' : 'hidden'}`}
      aria-hidden={!visible}
      onFocusCapture={() => onFocusChange?.(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onFocusChange?.(false);
        }
      }}
    >
      {activeTool !== 'none' && (
        <div
          className="annotation-subbar"
          role="toolbar"
          aria-label="Annotation options"
          onMouseEnter={() => onHoverChange?.(true)}
          onMouseLeave={() => onHoverChange?.(false)}
        >
          {activeTool === 'highlighter' && (
            <>
              <div className="annot-mode-toggle">
                <button
                  type="button"
                  className={`annot-mode-btn ${highlighterMode === 'brush' ? 'active' : ''}`}
                  onClick={() => onChangeHighlighterMode('brush')}
                  title="Freehand Highlighter (Shift+Drag for straight line)"
                >
                  <Highlighter size={13} />
                  <span>Brush</span>
                </button>
                <button
                  type="button"
                  className={`annot-mode-btn ${highlighterMode === 'text' ? 'active' : ''}`}
                  onClick={() => onChangeHighlighterMode('text')}
                  title="Text Selection Highlighter (Drag across text)"
                >
                  <Type size={13} />
                  <span>Text</span>
                </button>
              </div>

              <div className="toolbar-divider" />

              <div className="annot-swatch-group" role="group" aria-label="Highlighter colors">
                {HIGHLIGHTER_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    className={`annot-swatch ${highlighterColor === c.hex ? 'active' : ''}`}
                    style={{ background: c.hex }}
                    onClick={() => onChangeHighlighterColor(c.hex)}
                    title={`Highlighter: ${c.label}`}
                    aria-label={`Highlighter ${c.label}`}
                  />
                ))}
              </div>

              {highlighterMode === 'brush' && (
                <>
                  <div className="toolbar-divider" />
                  <div className="annot-size-group" role="group" aria-label="Highlighter size">
                    {HIGHLIGHTER_WIDTHS.map((w, idx) => (
                      <button
                        key={w.value}
                        type="button"
                        className={`annot-size-btn ${highlighterWidth === w.value ? 'active' : ''}`}
                        onClick={() => onChangeHighlighterWidth(w.value)}
                        title={`Size: ${w.label}`}
                        aria-label={`Highlighter size ${w.label}`}
                      >
                        <span
                          className="annot-size-dot"
                          style={{
                            width: 6 + idx * 4,
                            height: 6 + idx * 4,
                            background: highlighterColor,
                          }}
                        />
                      </button>
                    ))}
                  </div>
                </>
              )}
            </>
          )}

          {activeTool === 'marker' && (
            <>
              <div className="annot-swatch-group" role="group" aria-label="Marker colors">
                {MARKER_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    className={`annot-swatch ${markerColor === c.hex ? 'active' : ''}`}
                    style={{ background: c.hex }}
                    onClick={() => onChangeMarkerColor(c.hex)}
                    title={`Marker: ${c.label} (Shift+Drag for straight line)`}
                    aria-label={`Marker ${c.label}`}
                  />
                ))}
              </div>

              <div className="toolbar-divider" />

              <div className="annot-size-group" role="group" aria-label="Marker thickness">
                {MARKER_WIDTHS.map((w, idx) => (
                  <button
                    key={w.value}
                    type="button"
                    className={`annot-size-btn ${markerWidth === w.value ? 'active' : ''}`}
                    onClick={() => onChangeMarkerWidth(w.value)}
                    title={`Thickness: ${w.label}`}
                    aria-label={`Marker thickness ${w.label}`}
                  >
                    <span
                      className="annot-size-dot"
                      style={{
                        width: 4 + idx * 3,
                        height: 4 + idx * 3,
                        background: markerColor,
                      }}
                    />
                  </button>
                ))}
              </div>
            </>
          )}

          {activeTool === 'eraser' && (
            <>
              <span className="annot-eraser-hint">Click or drag on marks to erase</span>
              <div className="toolbar-divider" />
              <button
                type="button"
                className="annot-clear-btn"
                disabled={!hasPageAnnotations}
                onClick={onClearPageAnnotations}
                title={`Clear all markings on page ${currentPage}`}
              >
                <Trash2 size={13} />
                <span>Clear Page</span>
              </button>
            </>
          )}

          <div className="toolbar-divider" />

          <button
            type="button"
            className="glass-btn icon-only annot-action-btn"
            disabled={!canUndo}
            onClick={onUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="glass-btn icon-only annot-action-btn"
            disabled={!canRedo}
            onClick={onRedo}
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
          >
            <Redo2 size={14} />
          </button>
          <button
            type="button"
            className="glass-btn icon-only annot-action-btn"
            onClick={() => onSelectTool('none')}
            title="Done (Esc)"
            aria-label="Exit annotation mode"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div
        className="floating-toolbar"
        onMouseEnter={() => onHoverChange?.(true)}
        onMouseLeave={() => onHoverChange?.(false)}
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

        <button
          type="button"
          className={`glass-btn icon-only annot-tool-btn ${activeTool === 'highlighter' ? 'active' : ''}`}
          onClick={() => onSelectTool(activeTool === 'highlighter' ? 'none' : 'highlighter')}
          title="Highlighter (Brush & Text Highlight)"
          aria-label="Highlighter"
          aria-pressed={activeTool === 'highlighter'}
        >
          <Highlighter size={15} />
          <span className="tool-color-bar" style={{ background: highlighterColor }} />
        </button>

        <button
          type="button"
          className={`glass-btn icon-only annot-tool-btn ${activeTool === 'marker' ? 'active' : ''}`}
          onClick={() => onSelectTool(activeTool === 'marker' ? 'none' : 'marker')}
          title="Marker / Pen (Freehand & Shift+Drag Straight Line)"
          aria-label="Marker"
          aria-pressed={activeTool === 'marker'}
        >
          <PenTool size={15} />
          <span className="tool-color-bar" style={{ background: markerColor }} />
        </button>

        <button
          type="button"
          className={`glass-btn icon-only ${activeTool === 'eraser' ? 'active' : ''}`}
          onClick={() => onSelectTool(activeTool === 'eraser' ? 'none' : 'eraser')}
          title="Eraser (Click or drag to erase marks)"
          aria-label="Eraser"
          aria-pressed={activeTool === 'eraser'}
        >
          <Eraser size={15} />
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
    </div>
  );
};
