import { useEffect, type ReactNode } from 'react';
import { CloseIcon, StatusAlertIcon, StatusCheckIcon } from './icons';

export function StatusTag({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'ok' | 'err' | 'warn';
  children: ReactNode;
}) {
  const cls =
    tone === 'ok'
      ? 'status-tag status-ok'
      : tone === 'err'
        ? 'status-tag status-err'
        : tone === 'warn'
          ? 'status-tag status-warn'
          : 'status-tag';

  return (
    <span className={cls}>
      {tone === 'ok' && <StatusCheckIcon />}
      {(tone === 'err' || tone === 'warn') && <StatusAlertIcon />}
      <span>{children}</span>
    </span>
  );
}

export function FeedbackBanner({
  tone,
  message,
  onDismiss,
}: {
  tone: 'error' | 'ok' | 'info';
  message: string;
  onDismiss?: () => void;
}) {
  if (!message) return null;
  const cls =
    tone === 'error' ? 'alert alert-error' : tone === 'ok' ? 'alert alert-ok' : 'alert alert-info';

  return (
    <div className={cls} role={tone === 'error' ? 'alert' : 'status'}>
      <div className="row">
        {tone === 'ok' ? <StatusCheckIcon /> : <StatusAlertIcon />}
        <span>{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-label="Tutup pesan"
          onClick={onDismiss}
        >
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

export function ModalDialog({
  open,
  title,
  description,
  wide = false,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className={wide ? 'modal-backdrop modal-wide' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel stack">
        <div className="between">
          <div>
            <h2 id="modal-title">{title}</h2>
            {description && <div className="muted">{description}</div>}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-label="Tutup dialog"
            onClick={onClose}
          >
            <CloseIcon />
            <span>Tutup</span>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function StatePanel({
  kind,
  title,
  message,
  action,
}: {
  kind: 'loading' | 'empty' | 'error';
  title: string;
  message: string;
  action?: ReactNode;
}) {
  return (
    <div
      className={kind === 'error' ? 'alert alert-error' : 'panel-inset stack-sm'}
      role={kind === 'error' ? 'alert' : 'status'}
      style={{ flexDirection: 'column', alignItems: 'flex-start' }}
    >
      <strong>{title}</strong>
      <div className={kind === 'error' ? '' : 'muted'}>{message}</div>
      {action && <div style={{ marginTop: 4 }}>{action}</div>}
    </div>
  );
}

