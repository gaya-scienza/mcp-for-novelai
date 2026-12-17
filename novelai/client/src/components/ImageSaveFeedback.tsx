import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { CheckIcon, CloseIcon, FolderOpenIcon, RefreshIcon } from "./MaterialIcons";
import { uiLangOf, uiText, type UiText } from "../ui/i18n";
import type { ImageSaveNotice } from "../image-save-feedback";

export function ImageSaveNoticeCard({ notice, language, onDismiss, onOpen }: {
  notice: ImageSaveNotice; language: unknown; onDismiss: () => void; onOpen: (path: string) => Promise<{ ok: boolean }>;
}) {
  const lang = uiLangOf(language);
  const t: UiText = (key, params) => uiText(lang, key, params);
  const [paused, setPaused] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const busy = notice.state === "pending";
  useEffect(() => {
    // Long downloads never disappear on a timer. Errors remain until dismissed.
    if (paused || !["success", "cancelled"].includes(notice.state)) return;
    const timer = window.setTimeout(onDismiss, notice.state === "success" ? 8000 : 4000);
    return () => clearTimeout(timer);
  }, [notice.state, onDismiss, paused]);
  const title = busy
    ? t(notice.kind === "image" ? "save.pending" : `save.${notice.kind}`, { n: notice.total ?? 0 })
    : notice.state === "success"
      ? t(notice.kind === "archive" ? "save.archiveDone" : "save.success", { n: notice.saved ?? notice.total ?? 0 })
      : t(`save.${notice.state}`);
  return <section className={`image-save-notice is-${notice.state}`} role={notice.state === "error" || notice.state === "partial" ? "alert" : "status"}
    aria-live={notice.state === "error" ? "assertive" : "polite"} aria-atomic="true"
    onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocusCapture={() => setPaused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false); }}>
    <span className="image-save-notice-icon" aria-hidden="true">{busy ? <RefreshIcon /> : notice.state === "success" ? <CheckIcon /> : <CloseIcon />}</span>
    <div className="image-save-notice-content"><strong>{title}</strong>
      {busy ? <><p>{t("save.wait")}{notice.total ? t("save.total", { n: notice.total }) : null}</p><div className="image-save-progress" role="progressbar" aria-label={title}><span /></div></> : null}
      {!busy && notice.saved !== undefined ? <p>{t("save.saved", { n: notice.saved })}{notice.failed ? ` · ${t("save.failed", { n: notice.failed })}` : null}</p> : null}
      {notice.state === "cancelled" ? <p>{t("save.cancelledHint")}</p> : null}
      {notice.state === "error" || notice.state === "partial" ? <p>{t("save.failure")}{notice.errorCode ? ` (${notice.errorCode})` : ""}</p> : null}
      {notice.path ? <><p className="image-save-path" title={notice.path}>{t("save.location", { path: notice.path })}</p><button type="button" className="ui-btn ui-btn--sm" onClick={() => { void onOpen(notice.path!).then(result => setOpenFailed(!result.ok), () => setOpenFailed(true)); }}><FolderOpenIcon />{t("save.open")}</button></> : null}
      {openFailed ? <p role="alert">{t("save.openFailed")}</p> : null}
    </div>
    {!busy ? <button type="button" className="image-save-dismiss" aria-label={t("save.close")} onClick={onDismiss}><CloseIcon /></button> : null}
  </section>;
}

export function ImageSaveFeedback({ language }: { language: unknown }) {
  const [notices, setNotices] = useState<ImageSaveNotice[]>([]);
  useEffect(() => window.naiDesktop.onImageSaveFeedback?.(setNotices), []);
  return createPortal(<div className="image-save-feedback">{notices.map(notice => <ImageSaveNoticeCard key={notice.id} notice={notice} language={language}
    onDismiss={() => window.naiDesktop.dismissImageSaveFeedback(notice.id)} onOpen={path => window.naiDesktop.openInExplorer(path)} />)}</div>, document.body);
}
