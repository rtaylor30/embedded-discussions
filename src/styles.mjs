export const styles = `
.ed-root {
  --ed-blue: var(--discussion-accent,#2855cc);
  --ed-line: #e0e5ed;
  --ed-muted: #606d82;
  display:flex; height:100%; min-height:300px; background:#fff; color:#1b2639;
  font:14px/1.5 system-ui,sans-serif; container-type:inline-size; color-scheme:light;
}
.ed-root *, .ed-root *:before, .ed-root *:after { box-sizing:border-box }
.ed-root [hidden],.ed-root [disabled].ed-check { display:none!important }
.ed-root button, .ed-root input, .ed-root textarea { font:inherit; color:inherit; accent-color:var(--ed-blue) }
.ed-root button { border:0; display:inline-flex; align-items:center; justify-content:center; background:none; cursor:pointer; padding:6px; border-radius:7px; color:var(--ed-muted); min-width:32px; min-height:32px }
.ed-root button:hover,.ed-root button[aria-pressed=true] { background:#ebf0ff; color:var(--ed-blue) }
.ed-root :focus-visible { outline:2px solid var(--ed-blue); outline-offset:1px }
.ed-root button > svg { width:18px; height:18px; stroke:currentColor; fill:none; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; flex:none }
.ed-panes,.ed-panel { display:flex; min-width:0; min-height:0; flex:1 }
.ed-panel { flex-direction:column; overflow:hidden }
.ed-panel + .ed-panel { border-left:1px solid var(--ed-line) }
.ed-hierarchy { display:flex; align-items:center; justify-content:space-between; padding:5px 12px; gap:8px; border-bottom:1px solid var(--ed-line); background:#f7f9fd; font-size:13px }
.ed-root .ed-hierarchy button { gap:6px; color:var(--ed-blue); min-width:0; white-space:nowrap }
.ed-hierarchy button:last-child { flex:none; font-weight:600 }
.ed-hierarchy span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ed-header { padding:15px 18px; border-bottom:1px solid var(--ed-line); display:flex; gap:4px; align-items:center }
.ed-header h2 { margin:0; font-size:17px; letter-spacing:-.025em; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ed-header .ed-count { margin:0 auto 0 5px }
.ed-count { display:inline-block; padding:1px 7px; background:#eef1f6; color:#506079; font-size:12px; border-radius:6px; font-weight:600 }
.ed-list { overflow:auto; flex:1; padding:8px 0; overscroll-behavior:contain; scrollbar-width:thin; scrollbar-color:#d6dde9 transparent }
.ed-row { position:relative; display:flex; gap:11px; padding:12px 22px; align-items:flex-start }
.ed-row:hover,.ed-row:focus-within { background:#f8faff }
.ed-row.ed-selected,.ed-row.ed-open { background:#edf3ff }
.ed-avatar { width:34px; height:34px; flex:none; display:grid; place-items:center; background:#dfe8ff; color:#264896; font-weight:700; font-size:12px; border-radius:50% }
.ed-avatar[data-tone="1"] { color:#006454; background:#d1f1e9 }
.ed-avatar[data-tone="2"] { color:#923e19; background:#ffe2ca }
.ed-avatar[data-tone="3"] { color:#7144a2; background:#eee0ff }
.ed-avatar[data-tone="4"] { color:#913456; background:#ffe0ed }
.ed-content { min-width:0; flex:1; overflow-wrap:anywhere }
.ed-meta,.ed-reactions,.ed-inline,.ed-composer { display:flex; align-items:center; gap:8px }
.ed-meta { flex-wrap:wrap; margin-bottom:2px }
.ed-meta time,.ed-meta small { font-size:11px; color:var(--ed-muted) }
.ed-body { white-space:pre-wrap; color:#354158 }
.ed-body :is(p,pre,ul,ol,blockquote) { margin:4px 0 }
.ed-body pre { white-space:pre-wrap }
.ed-body code { font-size:.94em; background:#eef1f8; padding:1px 4px; border-radius:4px }
.ed-body a { color:var(--ed-blue) }
.ed-root .ed-pointer { width:100%; margin-top:4px; background:#f2f6ff; color:var(--ed-blue); text-align:left; gap:12px; border:1px solid #dbe5ff; padding:11px 14px; border-radius:10px }
.ed-pointer span:first-of-type { flex:1; min-width:0 }
.ed-pointer small { display:block; font-size:13px; color:#53617a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ed-root .ed-pointer.ed-anonymous { color:#354158; background:#fff; font-weight:400 }
.ed-root .ed-pointer.ed-anonymous:hover { background:#f2f6ff }
.ed-original { white-space:pre-wrap; overflow-wrap:anywhere }
.ed-body a[data-artifact-type] { border-radius:5px; padding:1px 4px; text-underline-offset:3px; font-weight:500 }
.ed-body [data-entity-type] { border-radius:4px; padding:1px 3px; color:var(--ed-blue); background:#edf3ff }
.ed-root .dc-menu button small { margin-left:auto; padding-left:10px; opacity:.8; overflow-wrap:anywhere }
.ed-pointer .ed-count { background:#e0eaff; color:var(--ed-blue) }
.ed-reactions { margin-top:7px }
.ed-reactions button { border:1px solid var(--ed-line); font-size:12px; min-height:24px; padding:2px 8px; border-radius:30px }
.ed-actions { display:none; position:absolute; top:0; right:16px; background:white; box-shadow:0 1px 5px #1b36551a; border:1px solid var(--ed-line); border-radius:8px }
.ed-panel[data-current=true] .ed-row:is(:hover,:focus-within) .ed-actions { display:flex }
.ed-check { position:absolute; margin:0; top:21px; left:4px; width:15px; height:15px; opacity:0; cursor:pointer }
.ed-row:is(:hover,:focus-within) .ed-check, .ed-choosing .ed-check { opacity:1 }
.ed-inline { padding:8px; flex-wrap:wrap; font-size:13px }
.ed-selection { padding:10px 14px; background:#f2f6ff }
.ed-inline :is(input,textarea),.ed-search { padding:6px 10px; background:white; border:1px solid #bac7dd; border-radius:7px; flex:1; min-width:80px }
.ed-inline textarea { width:100%; flex-basis:100% }
.ed-search { flex:none; margin:10px 16px 0 }
.ed-files { display:flex; gap:6px; flex-wrap:wrap; max-height:110px; overflow:auto; padding:10px 15px 0 }
.ed-panel[data-current=false] .ed-files { display:none }
.ed-chip,.ed-file { display:flex; background:#f6f8fc; border:1px solid var(--ed-line); border-radius:9px; gap:6px; font-size:12px; max-width:100%; align-items:center }
.ed-chip { padding-left:8px }
.ed-chip span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.ed-chip img { width:30px; height:30px; object-fit:cover; border-radius:4px }
.ed-file { flex-direction:column; width:fit-content; margin-top:6px; overflow:hidden; gap:0 }
.ed-file a,.ed-photo-dialog a { display:block; color:var(--ed-blue); padding:7px 10px; overflow-wrap:anywhere; text-decoration:none }
.ed-file a:hover { text-decoration:underline }
.ed-root .ed-file > button { max-width:100%; padding:0; cursor:zoom-in }
.ed-file > button img { max-width:100%; width:auto; max-height:200px; object-fit:contain }
.ed-photo-dialog { max-width:94vw; max-height:92dvh; background:white; color:#19263c; border:none; border-radius:14px; padding:12px }
.ed-photo-dialog::backdrop { background:#0c172caa }
.ed-photo-dialog img { display:block; max-width:100%; height:auto }
.ed-root .ed-photo-dialog button { display:block; margin-left:auto; position:sticky; top:0; background:#f4f6fb; color:#19263c }
.ed-composer { position:relative; background:white; border:1px solid #cdd6e4; border-radius:12px; margin:12px 18px 18px; padding:10px; box-shadow:0 2px 5px #23386208 }
.ed-root .dc-menu { position:absolute; bottom:calc(100% + 6px); left:0; z-index:5; padding:6px; width:min(340px,100%); max-height:220px; overflow:auto; background:white; border:1px solid var(--ed-line); border-radius:12px; box-shadow:0 8px 24px #20355220 }
.ed-root .dc-menu strong { display:block; padding:4px 9px; color:var(--ed-muted); font-size:12px }
.ed-root .dc-menu button { width:100%; justify-content:flex-start; text-align:left; white-space:pre-wrap; padding:7px 9px }
.ed-root .dc-menu button[aria-selected=true] { color:var(--ed-blue); background:#ebf0ff }
.ed-root .dc-editor { flex:1; min-width:0; max-height:190px; overflow:auto }
.ed-root .dc-editor .dc-widget-title { display:flex; align-items:center; justify-content:space-between; color:var(--ed-blue); font-weight:600 }
.ed-root .dc-editor :is(textarea,input) { width:100%; border-radius:6px; min-height:64px; border:1px solid var(--ed-line); padding:6px }
.ed-root .dc-editor [aria-invalid=true] { border-color:#bc4040 }
.ed-root .dc-editor small { color:var(--ed-muted) }
.ed-composer:focus-within { border-color:var(--ed-blue) }
.ed-composer textarea { flex:1; min-width:0; padding:4px 6px; resize:none; border:0; outline:none; background:none; align-self:center; height:48px }
.ed-root .ed-primary { background:var(--ed-blue); color:white; padding:7px 11px; font-weight:600 }
.ed-root .ed-primary:hover { color:white; background:#153fac }
.ed-root .ed-primary:disabled { background:#e8edf5; color:#596b89; cursor:default }
.ed-root .ed-older { display:flex; margin:4px auto; color:var(--ed-blue); font-size:13px }
.ed-empty { text-align:center; color:var(--ed-muted) }
@container (max-width:679px) {
  .ed-panel[data-current=false] { display:none }
  .ed-header { padding:10px; gap:1px }
  .ed-header h2 { font-size:15px }
  .ed-row { padding-right:14px; gap:8px }
  .ed-composer { margin:8px 12px 12px }
}
@media (hover:none) {
  .ed-root button { min-width:42px; min-height:42px }
  .ed-root .ed-actions { display:flex; position:static; box-shadow:none; border:none; background:transparent; margin-left:42px }
  .ed-panel[data-current=false] .ed-actions { display:none }
  .ed-row { flex-wrap:wrap }
  .ed-content { flex-basis:75% }
  .ed-check { height:24px; width:20px; left:1px }
}
`;
