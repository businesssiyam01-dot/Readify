import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, ScanText, Settings, X } from 'lucide-react';
import { OcrSettingsPanel } from './OcrSettingsModal';
import type { OcrConfig } from '../types/pdf';

interface OcrResultModalProps {
  text: string;
  confidence: number;
  engine: 'gemini' | 'offline';
  fallbackReason?: string;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onScanAgain: () => void;
}

export const OcrResultModal: React.FC<OcrResultModalProps> = ({
  text,
  confidence,
  engine,
  fallbackReason,
  loading,
  error,
  onClose,
  onScanAgain,
}) => {
  const [editedText, setEditedText] = useState(text);
  const [copied, setCopied] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [config, setConfig] = useState<OcrConfig>({ mode: 'ai', apiKey: '' });
  const [savedNotice, setSavedNotice] = useState(false);
  const [attentionBlink, setAttentionBlink] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const blinkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevLoadingRef = useRef(loading);

  useEffect(() => {
    return () => {
      if (blinkTimerRef.current) clearTimeout(blinkTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  const triggerAttentionBlink = () => {
    if (blinkTimerRef.current) clearTimeout(blinkTimerRef.current);
    setAttentionBlink(false);
    requestAnimationFrame(() => {
      setAttentionBlink(true);
      blinkTimerRef.current = setTimeout(() => {
        setAttentionBlink(false);
      }, 380);
    });
  };

  useEffect(() => {
    let active = true;
    window.electronAPI
      ?.getOcrConfig()
      .then((c) => {
        if (active && c) setConfig(c);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const scheduleCopiedReset = () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
  };

  useEffect(() => {
    setEditedText(text);
    const finishedLoading = prevLoadingRef.current && !loading;
    prevLoadingRef.current = loading;
    if (finishedLoading && text && !error) {
      navigator.clipboard
        .writeText(text)
        .then(() => {
          setCopied(true);
          scheduleCopiedReset();
        })
        .catch(() => {});
    }
  }, [text, loading, error]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 108), 320)}px`;
  }, [editedText, loading]);

  const handleCopy = async () => {
    if (!editedText) return;
    try {
      await navigator.clipboard.writeText(editedText);
      setCopied(true);
      scheduleCopiedReset();
    } catch {
      setCopied(false);
    }
  };

  const handleSaveConfig = async (next: OcrConfig) => {
    const saved = await window.electronAPI?.saveOcrConfig(next);
    if (saved) setConfig(saved);
    setSavedNotice(true);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => setSavedNotice(false), 1500);
  };

  return (
    <div
      className="ocr-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) triggerAttentionBlink();
      }}
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget) {
          if (blinkTimerRef.current) clearTimeout(blinkTimerRef.current);
          onClose();
        }
      }}
    >
      <div
        className={`ocr-modal ${attentionBlink ? 'attention-blink' : ''}`}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <div className="ocr-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="ocr-icon-box">
              <ScanText size={16} />
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: '#f1f5f9' }}>
                OCR Text Extraction
              </div>
              {!loading && !error && (
                <div
                  style={{ fontSize: 11, color: '#94a3b8', marginTop: 1 }}
                  title={fallbackReason || undefined}
                >
                  {engine === 'gemini' ? 'Gemini Vision AI' : 'Offline Tesseract'}
                  {fallbackReason ? ` (AI fallback: ${fallbackReason})` : ''}
                </div>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className={`ocr-close-btn ${showSettings ? 'active' : ''}`}
              onClick={() => setShowSettings((v) => !v)}
              title="OCR Engine Settings"
            >
              <Settings size={14} />
            </button>
            <button className="ocr-close-btn" onClick={onClose} title="Close (Esc)">
              <X size={15} />
            </button>
          </div>
        </div>

        {showSettings && (
          <OcrSettingsPanel
            config={config}
            onSelectMode={(mode) => handleSaveConfig({ ...config, mode })}
            onApiKeyChange={(apiKey) => setConfig((prev) => ({ ...prev, apiKey }))}
            showInlineSave
            savedNotice={savedNotice}
            onInlineSave={() => handleSaveConfig(config)}
          />
        )}

        {loading ? (
          <div className="ocr-loading-box">
            <div className="ocr-spinner" />
            <div style={{ fontSize: 13, color: '#94a3b8' }}>
              Extracting Bengali &amp; English text...
            </div>
          </div>
        ) : error ? (
          <div style={{ padding: '10px 2px', color: '#f87171', fontSize: 13 }}>
            OCR failed: {error}
          </div>
        ) : (
          <>
            <div className="ocr-field-meta">
              <span style={{ fontSize: 12.5, fontWeight: 500, color: '#cbd5e1' }}>
                Extracted Text
              </span>
              {confidence > 0 && (
                <span className="ocr-badge">
                  {engine === 'gemini' ? '99% AI' : `${confidence}% offline`}
                </span>
              )}
            </div>

            <textarea
              ref={textareaRef}
              className="ocr-textarea"
              value={editedText}
              spellCheck={false}
              onChange={(e) => {
                setEditedText(e.target.value);
                setCopied(false);
              }}
              placeholder="No readable text detected in this area."
              rows={4}
            />

            <div className="ocr-modal-footer" style={{ justifyContent: 'flex-end' }}>
              <button className="ocr-btn-secondary" onClick={onScanAgain}>
                <ScanText size={14} />
                <span>Scan Again</span>
              </button>

              <button
                className={`ocr-btn-primary ${copied ? 'copied' : ''}`}
                onClick={handleCopy}
                disabled={!editedText.trim()}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span>{copied ? 'Copied' : 'Copy Text'}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
