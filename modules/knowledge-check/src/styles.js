// Styles are injected once so the widget needs nothing from a book's own CSS.
export const STYLE_ID = "knowledge-check-styles"

export const CSS = `
div.knowledge-check[data-knowledge-check-mounted] {
    margin: 1.5rem 0;
}
.kc-card {
    border: 1px solid rgba(128, 128, 128, .45);
    border-radius: 10px;
    padding: .9rem 1rem 1rem;
    font-size: .95rem;
}
.kc-head { display: flex; align-items: center; justify-content: space-between; gap: .75rem; flex-wrap: wrap; }
.kc-title { font-weight: 700; margin: 0; }
.kc-status { font-size: .8rem; padding: .1rem .6rem; border-radius: 99px; background: rgba(128, 128, 128, .2); }
.kc-status[data-state="listening"] { background: rgba(34, 160, 80, .25); }
.kc-status[data-state="thinking"] { background: rgba(230, 170, 0, .3); }
.kc-status[data-state="speaking"] { background: rgba(40, 100, 220, .25); }
.kc-intro { margin: .4rem 0 .6rem; opacity: .85; }
.kc-controls { display: flex; align-items: center; gap: .6rem; flex-wrap: wrap; margin: .5rem 0; }
.kc-card button { font: inherit; padding: .4rem .9rem; border-radius: 8px; border: 1px solid rgba(128, 128, 128, .6); background: rgba(128, 128, 128, .12); color: inherit; cursor: pointer; }
.kc-card button.kc-primary { background: #1e3a8a; border-color: #1e3a8a; color: #fff; }
.kc-card button[disabled] { opacity: .55; cursor: default; }
.kc-card button:focus-visible, .kc-card select:focus-visible, .kc-card input:focus-visible { outline: 2px solid #1e3a8a; outline-offset: 2px; }
.kc-voice { display: inline-flex; align-items: center; gap: .4rem; font-size: .85rem; }
.kc-voice select { font: inherit; max-width: 17rem; padding: .25rem; border-radius: 6px; }
.kc-voice-info { display: block; font-size: .8rem; opacity: .75; min-height: 1.2em; }
.kc-level { height: 5px; border-radius: 3px; background: rgba(128, 128, 128, .2); margin: .4rem 0; overflow: hidden; }
.kc-level > div { height: 100%; width: 0; background: #1e3a8a; }
.kc-note { margin: .5rem 0; font-size: .9rem; }
.kc-note[data-kind="error"], .kc-note[data-kind="limit"] { color: #b42318; }
.kc-note a { color: inherit; font-weight: 600; }
.kc-transcript { max-height: 18rem; overflow-y: auto; margin: .5rem 0; }
.kc-transcript:empty { display: none; }
.kc-msg { margin: .35rem 0; padding: .45rem .7rem; border-radius: 8px; background: rgba(128, 128, 128, .12); }
.kc-msg[data-role="assistant"] { background: rgba(40, 100, 220, .12); }
.kc-msg b { display: block; font-size: .72rem; text-transform: uppercase; letter-spacing: .04em; opacity: .7; }
.kc-interim { min-height: 1.3em; font-style: italic; opacity: .65; }
.kc-text { display: flex; gap: .5rem; margin-top: .4rem; }
.kc-text input { flex: 1; font: inherit; padding: .4rem .6rem; border-radius: 8px; border: 1px solid rgba(128, 128, 128, .6); background: transparent; color: inherit; }
.kc-tip { display: block; margin-top: .5rem; font-size: .78rem; opacity: .7; }
`
