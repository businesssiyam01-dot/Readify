import React from 'react';
import { FolderOpen, Sparkles, FileText, UploadCloud } from 'lucide-react';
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

  return (
    <div className="welcome-wrap">
      <div className="welcome-card">
        <div className="welcome-hero">
          <div>
            <div className="welcome-badge">
              <Sparkles size={13} />
              <span>Windows 11 Desktop Acrylic Glass</span>
            </div>
            <h1 className="welcome-title">LuminaPDF Reader</h1>
            <p className="welcome-sub">
              Modern glassmorphism PDF studio with real-time desktop background blur.
              Move this window over your wallpaper or apps to see the live frosted glass effect.
            </p>
          </div>

          <button className="glass-btn-primary" onClick={onOpenDialog}>
            <FolderOpen size={17} />
            <span>Open PDF File</span>
          </button>
        </div>

        <div className={`dropzone ${isDragging ? 'dragging' : ''}`}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div className="quick-file-icon" style={{ width: 42, height: 42 }}>
              <UploadCloud size={20} />
            </div>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                Drag & drop any PDF right here
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                Or press Ctrl+O to browse your files
              </div>
            </div>
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>PDF • High-DPI</span>
        </div>

        {combined.length > 0 && (
          <div>
            <div className="popover-title" style={{ marginBottom: 10 }}>
              Quick Open Documents
            </div>
            <div className="quick-grid">
              {combined.slice(0, 6).map((file) => {
                const saved = getReadingState(file);
                return (
                  <button
                    key={file.path}
                    className="quick-file-card"
                    onClick={() => onOpenPath(file.path)}
                    title={file.path}
                  >
                    <div className="quick-file-icon">
                      <FileText size={17} />
                    </div>
                    <div className="quick-file-meta">
                      <div className="quick-file-name">{file.name}</div>
                      <div className="quick-file-size">
                        {formatBytes(file.size)}
                        {saved ? ` • Page ${saved.page} • ${Math.round(saved.scale * 100)}%` : ''}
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
