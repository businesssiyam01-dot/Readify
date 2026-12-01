import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, ScanText, Sparkles, WifiOff, X } from 'lucide-react';
import type { OcrConfig, OcrModeEngine } from '../types/pdf';

interface OcrSettingsPanelProps {
  config: OcrConfig;
  onSelectMode: (mode: OcrModeEngine) => void;
  onApiKeyChange: (apiKey: string) => void;
  inputRef?: React.RefObject<HTMLInputElement>;
  showInlineSave?: boolean;
  savedNotice?: boolean;
  onInlineSave?: () => void;
}

export const OcrSettingsPanel: React.FC<OcrSettingsPanelProps> = ({
  config,
  onSelectMode,
  onApiKeyChange,
  inputRef,
  showInlineSave = false,
  savedNotice = false,
  onInlineSave,
}) => {
  const [showKey, setShowKey] = useState(false);

  return (
    <div className="ocr-settings-panel">
      <div className="ocr-mode-pills">
        <button
          type="button"
          className={`ocr-mode-pill ${config.mode === 'ai' ? 'active' : ''}`}
          onClick={() => onSelectMode('ai')}
        >
          <Sparkles size={13} />
          <span>Gemini AI (99%)</span>
        </button>
        <button
          type="button"
          className={`ocr-mode-pill ${config.mode === 'offline' ? 'active' : ''}`}
          onClick={() => onSelectMode('offline')}
        >
          <WifiOff size={13} />
          <span>Offline</span>
        </button>
      </div>

      {config.mode === 'ai' && (
        <>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <div className="ocr-key-input-wrap">
              <input
                ref={inputRef}
                type={showKey ? 'text' : 'password'}
                className="ocr-key-input-field"
                placeholder="Paste Google AI Studio API Key"
                value={config.apiKey}
                onChange={(e) => onApiKeyChange(e.target.value)}
                spellCheck={false}
                autoComplete="off"
              />
              <button
                type="button"
                className="password-eye-btn"
                onClick={() => setShowKey((v) => !v)}
                tabIndex={-1}
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                title={showKey ? 'Hide API key' : 'Show API key'}
              >
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            {showInlineSave && onInlineSave && (
              <button
                type="button"
                className="ocr-btn-secondary"
                style={{ height: 34, padding: '0 10px', fontSize: 12 }}
                onClick={onInlineSave}
              >
                {savedNotice ? 'Saved' : 'Save'}
              </button>
            )}
          </div>
          {!config.apiKey.trim() && (
            <div className="ocr-settings-hint">
              Without an API key, OCR falls back to Offline Tesseract.
            </div>
          )}
        </>
      )}
    </div>
  );
};

interface OcrSettingsModalProps {
  onClose: () => void;
  onSaved?: (config: OcrConfig) => void;
}

export const OcrSettingsModal: React.FC<OcrSettingsModalProps> = ({ onClose, onSaved }) => {
  const [config, setConfig] = useState<OcrConfig>({ mode: 'ai', apiKey: '' });
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attentionBlink, setAttentionBlink] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const blinkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (blinkTimerRef.current) clearTimeout(blinkTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    window.electronAPI
      ?.getOcrConfig()
      .then((c) => {
        if (!active) return;
        if (c) setConfig(c);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!loaded || config.mode !== 'ai') return;
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [loaded, config.mode]);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const saved = (await window.electronAPI?.saveOcrConfig(config)) ?? config;
      onSaved?.(saved);
      onClose();
    } finally {
      setSaving(false);
    }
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
        className={`ocr-modal ocr-settings-modal ${attentionBlink ? 'attention-blink' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ocr-settings-title"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <div className="ocr-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="ocr-icon-box">
              <ScanText size={16} />
            </div>
            <div>
              <div
                id="ocr-settings-title"
                style={{ fontSize: 15, fontWeight: 600, color: '#f1f5f9' }}
              >
                OCR Settings
              </div>
              <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 1 }}>
                Configure OCR engine &amp; Gemini API key
              </div>
            </div>
          </div>

          <button
            type="button"
            className="ocr-close-btn"
            onClick={onClose}
            title="Close (Esc)"
          >
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="password-form">
          <OcrSettingsPanel
            config={config}
            inputRef={inputRef}
            onSelectMode={(mode) => setConfig((prev) => ({ ...prev, mode }))}
            onApiKeyChange={(apiKey) => setConfig((prev) => ({ ...prev, apiKey }))}
          />

          <div className="ocr-modal-footer" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
            <button type="button" className="ocr-btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="ocr-btn-primary" disabled={saving}>
              <span>{saving ? 'Saving...' : 'Save'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
