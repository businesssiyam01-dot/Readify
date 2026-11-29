import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Eye, EyeOff, Lock, X } from 'lucide-react';

interface PasswordModalProps {
  fileName: string;
  incorrect: boolean;
  submitting: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}

export const PasswordModal: React.FC<PasswordModalProps> = ({
  fileName,
  incorrect,
  submitting,
  onSubmit,
  onCancel,
}) => {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [editedSinceError, setEditedSinceError] = useState(false);
  const [attentionBlink, setAttentionBlink] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const blinkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (blinkTimerRef.current) clearTimeout(blinkTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (incorrect) {
      setEditedSinceError(false);
    }
    if (!submitting) {
      const id = requestAnimationFrame(() => {
        inputRef.current?.focus();
        if (incorrect) {
          inputRef.current?.select();
        }
      });
      return () => cancelAnimationFrame(id);
    }
  }, [fileName, incorrect, submitting]);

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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || submitting) return;
    setEditedSinceError(false);
    onSubmit(password);
  };

  const showError = incorrect && !editedSinceError && !submitting;

  return (
    <div
      className="ocr-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) triggerAttentionBlink();
      }}
    >
      <div
        className={`ocr-modal password-modal ${attentionBlink ? 'attention-blink' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="password-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ocr-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div className="ocr-icon-box" style={{ flexShrink: 0 }}>
              <Lock size={15} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                id="password-modal-title"
                style={{ fontSize: 15, fontWeight: 600, color: '#f1f5f9' }}
              >
                Password Required
              </div>
              <div className="password-file-name" title={fileName}>
                {fileName}
              </div>
            </div>
          </div>

          <button
            type="button"
            className="ocr-close-btn"
            onClick={onCancel}
            title="Cancel (Esc)"
          >
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="password-form">
          <div style={{ fontSize: 12.5, color: '#94a3b8' }}>
            This PDF is encrypted. Enter its password to unlock and view it.
          </div>

          <div className={`password-input-wrap ${showError ? 'has-error' : ''}`}>
            <input
              ref={inputRef}
              type={showPassword ? 'text' : 'password'}
              className="password-input"
              placeholder="Enter PDF password"
              value={password}
              disabled={submitting}
              onChange={(e) => {
                setPassword(e.target.value);
                if (incorrect) setEditedSinceError(true);
              }}
            />
            <button
              type="button"
              className="password-eye-btn"
              onClick={() => setShowPassword((v) => !v)}
              tabIndex={-1}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              title={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>

          {showError && (
            <div className="password-error" role="alert">
              <AlertCircle size={13} />
              <span>Incorrect password. Please try again.</span>
            </div>
          )}

          <div className="ocr-modal-footer" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
            <button type="button" className="ocr-btn-secondary" onClick={onCancel}>
              Cancel
            </button>
            <button
              type="submit"
              className="ocr-btn-primary"
              disabled={!password || submitting}
            >
              {submitting ? 'Unlocking...' : 'Unlock PDF'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
