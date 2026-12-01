import React from 'react';
import { ArrowUpRight, FolderOpen } from 'lucide-react';
import type { WorkspacePdfItem } from '../types/pdf';
import { getReadingState } from '../utils/readingState';

interface WelcomeScreenProps {
  workspacePdfs: WorkspacePdfItem[];
  recentPdfs: WorkspacePdfItem[];
  isDragging: boolean;
  onOpenDialog: () => void;
  onOpenPath: (filePath: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const ReadifyLogoMark: React.FC<{ size?: number }> = ({ size = 72 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 512 512"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      fill="#FFFFFF"
      stroke="#E3E3E8"
      strokeWidth="4"
      d="M 98 36 L 324 36 L 436 148 L 436 454 C 436 466.15 426.15 476 414 476 L 98 476 C 85.85 476 76 466.15 76 454 L 76 58 C 76 45.85 85.85 36 98 36 Z"
    />
    <path
      fill="#D90429"
      d="M 324 36 L 324 134 C 324 141.73 330.27 148 338 148 L 436 148 Z"
    />
    <rect x="132" y="204" width="186" height="40" rx="7" fill="#0D0D0D" />
    <rect x="132" y="280" width="248" height="26" rx="5" fill="#0D0D0D" />
    <rect x="132" y="336" width="210" height="26" rx="5" fill="#6B6B72" />
    <rect x="132" y="392" width="144" height="26" rx="5" fill="#6B6B72" />
  </svg>
);

const MiniPdfMark: React.FC<{ highlight?: boolean }> = ({ highlight = false }) => (
  <svg
    width="22"
    height="26"
    viewBox="0 0 26 30"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M3 1.5H17.5L24.5 8.5V27C24.5 27.8284 23.8284 28.5 23 28.5H3C2.17157 28.5 1.5 27.8284 1.5 27V3C1.5 2.17157 2.17157 1.5 3 1.5Z"
      fill="#FFFFFF"
      fillOpacity={highlight ? 0.96 : 0.88}
    />
    <path
      d="M17.5 1.5V7.5C17.5 8.05228 17.9477 8.5 18.5 8.5H24.5L17.5 1.5Z"
      fill={highlight ? '#D90429' : '#6B6B72'}
    />
    <rect x="5" y="12.5" width="10" height="2.4" rx="1" fill="#0D0D0D" />
    <rect x="5" y="17.2" width="14" height="1.8" rx="0.9" fill="#0D0D0D" />
    <rect x="5" y="21.2" width="11" height="1.8" rx="0.9" fill="#6B6B72" />
  </svg>
);

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  workspacePdfs,
  recentPdfs,
  isDragging,
  onOpenDialog,
  onOpenPath,
}) => {
  const combined = [...recentPdfs];
  for (const item of workspacePdfs) {
    if (!combined.some((r) => r.path === item.path)) {
      combined.push(item);
    }
  }

  const quickItems = combined.slice(0, 3);

  return (
    <div className="welcome-wrap">
      <div className="welcome-ambient" aria-hidden="true" />

      <div className="welcome-stage">
        {/* Stacked Centered Brand Logo + Name */}
        <div className="welcome-brand-stack">
          <ReadifyLogoMark size={72} />
          <h1 className="welcome-title">
            Readify<span className="welcome-title-dot">.</span>
          </h1>
        </div>

        {/* Single Centered Click-or-Drag Box */}
        <button
          type="button"
          className={`welcome-open-box ${isDragging ? 'dragging' : ''}`}
          onClick={onOpenDialog}
        >
          <FolderOpen size={16} className="welcome-open-icon" />
          <span>
            {isDragging ? 'Release to open PDF' : 'Click to open PDF file or drag here'}
          </span>
        </button>

        {/* Last 3 Recent Documents — Centered from the Middle */}
        {quickItems.length > 0 && (
          <div className="quick-section">
            <div className="quick-section-title">RECENT DOCUMENTS</div>

            <div className="quick-grid">
              {quickItems.map((file, idx) => {
                const saved = getReadingState(file);
                const isFeatured = idx === 0 || Boolean(saved);
                return (
                  <button
                    key={file.path}
                    className="quick-file-card"
                    onClick={() => onOpenPath(file.path)}
                    title={file.path}
                  >
                    <div className="quick-card-top">
                      <MiniPdfMark highlight={isFeatured} />
                      <ArrowUpRight size={13} className="quick-arrow" />
                    </div>

                    <div className="quick-file-meta">
                      <div className="quick-file-name">{file.name}</div>
                      <div className="quick-file-size">
                        {formatBytes(file.size)}
                        {saved ? ` · ${Math.round(saved.scale * 100)}%` : ''}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
