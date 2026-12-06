/* Mes notes — carnet hors ligne, synchronisé avec Google Drive (dossier « Mes notes »). */
(() => {
"use strict";

/* ===== Réglages ===== */
const CONFIG = {
  API: "https://script.google.com/macros/s/AKfycbzrB_JQ27da6ES1OQoHV2QE9y8z_yZGOoGBOj4rSZkn8-cd8Vz3sGVLeNB4F-zo2jqx/exec",   // relais Apps Script (compte emc.castaing) ; la clé arrive par le lien d'installation
};

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = p => p + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ===== Stockage sur l'appareil (IndexedDB) ===== */
let _db;
function idb(){ return _db || (_db = new Promise((ok, ko) => {
  const r = indexedDB.open("mesnotes", 1);
  r.onupgradeneeded = () => { r.result.createObjectStore("notes", {keyPath:"id"}); r.result.createObjectStore("kv"); };
  r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
})); }
async function tx(store, mode, fn){ const d = await idb(); return new Promise((ok, ko) => { const t = d.transaction(store, mode); const s = t.objectStore(store); const res = fn(s); t.oncomplete = () => ok(res instanceof IDBRequest ? res.result : res); t.onerror = () => ko(t.error); }); }
const dbAll = () => tx("notes", "readonly", s => s.getAll());
const dbPut = n => tx("notes", "readwrite", s => s.put(n));
const dbPutMany = arr => tx("notes", "readwrite", s => arr.forEach(n => s.put(n)));
const dbDel = id => tx("notes", "readwrite", s => s.delete(id));
const kvGet = k => tx("kv", "readonly", s => s.get(k));
const kvSet = (k, v) => tx("kv", "readwrite", s => s.put(v, k));

/* ===== État ===== */
const S = { notes:{}, q:"", main:{kind:"note", id:null}, showAll:60, archive:null, archShow:150, afolder:"" };
let FOLD = {pinned:false, notes:false}; try{ Object.assign(FOLD, JSON.parse(localStorage.getItem("mn.fold")||"{}")); }catch(e){}
const live = () => Object.values(S.notes).filter(n => !n.deleted);
const plainNotes = () => live().filter(n => n.kind === "note" && !n._new);
function special(kind, title){
  let n = live().find(x => x.kind === kind);
  if(!n){ n = {id:kind, kind, title, body:"", pinned:false, created:Date.now(), updated:Date.now(), dirty:false}; S.notes[n.id] = n; dbPut(n); }
  return n;
}
async function save(n){ n.dirty = true; S.notes[n.id] = n; const c = {...n}; delete c._new; await dbPut(c); scheduleSync(); }

/* ===== Dates ===== */
function fmtShort(ms){ if(!ms) return ""; const d=new Date(ms), n=new Date();
  if(d.toDateString()===n.toDateString()) return d.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"});
  if(n-d < 6*864e5) return d.toLocaleDateString("fr-FR",{weekday:"long"});
  return d.toLocaleDateString("fr-FR",{day:"2-digit",month:"2-digit",year:"2-digit"}); }
const fmtLong = ms => ms ? new Date(ms).toLocaleDateString("fr-FR",{day:"numeric",month:"long",year:"numeric"})+" à "+new Date(ms).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}) : "";
const fullText = n => (n.title||"") + (n.body ? "\n" + n.body : "");
const snippet = n => (n.body||"").replace(/^---\n[\s\S]*?\n---\n?/,"").replace(/[#*>\[\]_`-]/g," ").replace(/\s+/g," ").trim().slice(0,90);
const setPane = p => $("#app").dataset.pane = p;

/* ===== À faire : une note-liste « - [ ] … » ===== */
function parseTodos(body){ return (body||"").split("\n").map(l => l.match(/^\s*[-*] \[( |x|X)\] (.*)$/)).filter(Boolean).map((m,i)=>({i, done:m[1]!==" ", text:m[2]})); }
function writeTodos(list){ const open=list.filter(t=>!t.done), done=list.filter(t=>t.done);
  return open.map(t=>`- [ ] ${t.text}`).join("\n") + (done.length ? "\n\n## Fait\n" + done.map(t=>`- [x] ${t.text}`).join("\n") : "") + "\n"; }
function todoNote(){ return special("todo", "À faire"); }

/* ===== Barre de côté ===== */
function noteItem(n){
  const on = S.main.kind==="note" && S.main.id===n.id;
  return `<button class="item ${on?"on":""}" data-nid="${esc(n.id)}"><div class="t">${esc(n.title||"Nouvelle note")}</div><div class="s"><span class="d">${esc(fmtShort(n.updated))}</span>${esc(snippet(n))||"Aucun texte"}</div></button>`;
}
function renderSide(){
  const q = S.q.trim().toLowerCase();
  let ns = plainNotes();
  if(q){ const fq = sfold(q); ns = ns.filter(n => sfold(fullText(n)).includes(fq)); }
  ns.sort((a,b)=>b.updated-a.updated);
  const pinned = ns.filter(n=>n.pinned), rest = ns.filter(n=>!n.pinned);
  const openTodos = parseTodos((live().find(n=>n.kind==="todo")||{}).body).filter(t=>!t.done).length;
  const fold = (key,label,count,inner) => { const open = q ? true : FOLD[key];
    return `<button class="fold" data-fold="${key}" aria-expanded="${open}"><span class="chev">›</span>${label}<span class="n">${count||""}</span></button>` + (open ? `<div class="sub">${inner}</div>` : ""); };
  let h = "";
  if(!q){
    h += `<button class="item row ${S.main.kind==="codes"?"on":""}" data-go="codes">Codes</button>`;
    h += `<button class="item row ${S.main.kind==="todo"?"on":""}" data-go="todo">À faire <span class="n">${openTodos||""}</span></button>`;
    h += `<button class="item row ${S.main.kind==="graph"?"on":""}" data-go="graph">Graphe</button>`;
  }
  if(q){ const fq = sfold(q); for(const [k,label] of [["codes","Codes"],["todo","À faire"]]){ const sn = live().find(n=>n.kind===k); if(sn && sfold(fullText(sn)).includes(fq)) h += `<button class="item row" data-go="${k}">${label}</button>`; } }
  if(pinned.length || !q) h += fold("pinned","Épinglées",pinned.length, pinned.length ? pinned.map(noteItem).join("") : `<div class="more">Aucune note épinglée</div>`);
  let inner = rest.length ? rest.slice(0, q?200:S.showAll).map(noteItem).join("") : `<div class="more">${q?"Aucune note":"Pas encore de note"}</div>`;
  if(!q && rest.length > S.showAll) inner += `<button class="more" data-act="showmore">Afficher les ${rest.length-S.showAll} autres…</button>`;
  h += fold("notes","Notes",rest.length,inner);
  if(q){
    if(S.archive && S.archive.length){ const am = archMatches(q,""); if(am.length) h += `<div class="s-label">Archive Evernote (${am.length})</div>` + am.slice(0,40).map(([n,i])=>`<button class="item" data-aid="${i}"><div class="t">${esc(n.t||"Sans titre")}</div><div class="s"><span class="d">${esc(fmtShort(n.u))}</span>${esc(n.f||"")}</div></button>`).join(""); }
    else if(!S.archive){ h += `<div class="more">Recherche dans l'archive Evernote…</div>`; if(!S._archLoading){ S._archLoading = true; loadArchive().then(() => { S._archLoading = false; if(S.q.trim()) renderSide(); }); } }
  } else {
    h += `<button class="item row ${S.main.kind==="archive"?"on":""}" data-go="archive">Archive Evernote <span class="n">${S.archCount||""}</span></button>`;
  }
  $("#side").innerHTML = h;
}
$("#q").addEventListener("input", e => { clearTimeout(e.target._t); e.target._t = setTimeout(() => { S.q = e.target.value; renderSide(); HIT.cur = 0; markHits(true); }, 120); });
$("#side").addEventListener("click", e => {
  const fb = e.target.closest("[data-fold]"); if(fb && !S.q.trim()){ const k=fb.dataset.fold; FOLD[k]=!FOLD[k]; try{ localStorage.setItem("mn.fold", JSON.stringify(FOLD)); }catch(_){} renderSide(); return; }
  const a = e.target.closest("[data-act]")?.dataset.act;
  if(a==="showmore"){ S.showAll += 200; renderSide(); return; }
  if(a==="searcharch"){ loadArchive().then(renderSide); return; }
  const g = e.target.closest("[data-go]"); if(g){ const k=g.dataset.go; if(k==="codes") show({kind:"codes", id:special("codes","Codes").id}); else show({kind:k}); return; }
  const n = e.target.closest("[data-nid]"); if(n){ show({kind:"note", id:n.dataset.nid}); return; }
  const ar = e.target.closest("[data-aid]"); if(ar){ show({kind:"anote", idx:+ar.dataset.aid}); return; }
});
$("#newBtn").onclick = () => newNote();

/* ===== Page de droite ===== */
const ico = {
  pinOff:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4H6l4-4z"/></svg>`,
  pinOn:`<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="color:var(--accent)"><path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4H6l4-4z"/></svg>`,
  trash:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/></svg>`,
  neu:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
};

/* ===== Recherche dans la note : aller au mot cherché ===== */
const DIA = /[̀-ͯ]/g;
const sfold = s => (s||"").normalize("NFD").replace(DIA,"").toLowerCase().replace(/[’']/g,"'");
function findAll(text, q){
  q = sfold(q.trim()); if(!q) return [];
  let f = "", map = [];
  for(let i=0;i<text.length;i++){ const c = text[i]; let k = c.normalize("NFD").replace(DIA,"").toLowerCase(); if(c==="’") k="'"; for(let j=0;j<k.length;j++){ f += k[j]; map.push(i); } }
  const out = []; let at = f.indexOf(q);
  while(at >= 0){ out.push([map[at], map[at+q.length-1]+1]); at = f.indexOf(q, at+q.length); }
  return out;
}
let HIT = {list:[], cur:0};
function markHits(jump){
  const t = $("#text"), hl = $("#hl"); if(!t || !hl) return;
  const q = (S.q||"").trim();
  HIT.list = q ? findAll(t.value, q) : [];
  if(!HIT.list.length){ hl.innerHTML = ""; renderHitBar(); return; }
  if(HIT.cur >= HIT.list.length) HIT.cur = 0;
  let h = "", last = 0;
  HIT.list.forEach(([a,b],k) => { h += esc(t.value.slice(last,a)) + `<mark${k===HIT.cur?' class="cur"':''}>` + esc(t.value.slice(a,b)) + "</mark>"; last = b; });
  hl.innerHTML = h + esc(t.value.slice(last)) + "\n";
  renderHitBar();
  if(jump) scrollToHit();
}
function scrollToHit(){
  const m = document.querySelector("#hl mark.cur"), pg = $(".page"), t = $("#text"); if(!m || !pg) return;
  const y = m.getBoundingClientRect().top - pg.getBoundingClientRect().top + pg.scrollTop;
  pg.scrollTo({top: Math.max(0, y - pg.clientHeight/3), behavior: "smooth"});
  const [a,b] = HIT.list[HIT.cur] || []; if(t && a!=null){ try{ t.setSelectionRange(a,b); }catch(_){} }
}
function stepHit(d){ if(!HIT.list.length) return; HIT.cur = (HIT.cur + d + HIT.list.length) % HIT.list.length; markHits(true); }
function renderHitBar(){
  let bar = $("#hitbar");
  if(!HIT.list.length || !["note","codes","anote"].includes(S.main.kind)){ if(bar) bar.remove(); return; }
  if(!bar){ bar = document.createElement("div"); bar.id = "hitbar"; document.body.appendChild(bar); }
  bar.innerHTML = `<span>« ${esc(S.q.trim())} » ${HIT.cur+1}/${HIT.list.length}</span><button data-hit="-1" aria-label="Précédent">↑</button><button data-hit="1" aria-label="Suivant">↓</button><button data-hit="0" aria-label="Fermer">×</button>`;
}
document.addEventListener("click", e => { const b = e.target.closest("[data-hit]"); if(!b) return; const d = +b.dataset.hit;
  if(d) stepHit(d); else { const q=$("#q"); q.value=""; S.q=""; HIT={list:[],cur:0}; markHits(false); renderSide(); } });
const backBtn = `<button class="back" data-act="back">‹ Notes</button>`;
function show(m){ leaveNote(); S.main = m; renderMain(); renderSide(); setPane("main"); $(".page").scrollTop = 0; }
function grow(t){ t.style.height="auto"; t.style.height=Math.max(t.scrollHeight, innerHeight*0.7)+"px"; }
function editor(n, editable=true){
  $("#page").innerHTML = `<div class="tw"><div class="hl" id="hl" aria-hidden="true"></div><textarea id="text" spellcheck="true" placeholder="Écris…" ${editable?"":"readonly"}>${esc(fullText(n))}</textarea></div><div class="links" id="links"></div>`;
  const t = $("#text"); grow(t);
  if(editable) t.addEventListener("input", () => { grow(t); dirty = true; scheduleCommit(); if(HIT.list.length) markHits(false); });
  renderLinks();
  HIT = {list:[], cur:0};
  if((S.q||"").trim()) requestAnimationFrame(() => markHits(true)); else renderHitBar();
}
function renderMain(){
  const m = S.main, bar = $("#bar");
  if(m.kind!=="graph") stopGraph();
  $("#page").classList.toggle("wide", m.kind==="graph");
  if(m.kind==="graph"){ renderGraph(); return; }
  if(m.kind==="note" || m.kind==="codes"){
    const n = S.notes[m.id]; if(!n || n.deleted){ newNote(); return; }
    const plain = n.kind==="note";
    bar.innerHTML = `${backBtn}
      ${plain?`<button class="icon" data-act="pin" title="${n.pinned?"Désépingler":"Épingler"}">${n.pinned?ico.pinOn:ico.pinOff}</button>`:""}
      <span class="when" id="when">${n._new?"":esc(fmtLong(n.updated))}</span>
      ${plain?`<button class="icon" data-act="del" title="Supprimer">${ico.trash}</button>`:""}
      <button class="icon" data-act="new" title="Nouvelle note">${ico.neu}</button>`;
    editor(n);
    if(n._new) setTimeout(() => $("#text") && $("#text").focus(), 30);
  } else if(m.kind==="todo"){
    bar.innerHTML = `${backBtn}<span class="when"></span>`;
    const list = parseTodos(todoNote().body), open = list.filter(t=>!t.done), done = list.filter(t=>t.done);
    const row = t => `<div class="todo" data-ti="${t.i}"><button class="chk ${t.done?"done":""}" data-act="toggle" aria-label="Cocher"></button><div class="tt ${t.done?"done":""}" contenteditable="${!t.done}" data-act="edit">${esc(t.text)}</div><button class="x" data-act="tdel" aria-label="Supprimer">×</button></div>`;
    $("#page").innerHTML = `<h2>À faire</h2><input class="add" id="addTodo" placeholder="+ Ajouter (Entrée)">` +
      (open.length ? open.map(row).join("") : `<div class="empty">Rien à faire.</div>`) +
      (done.length ? `<details><summary>Fait (${done.length})</summary>${done.map(row).join("")}</details>` : "");
    $("#addTodo").addEventListener("keydown", e => { if(e.key==="Enter" && !e.isComposing){ const v=e.target.value.trim(); if(v){ const l=parseTodos(todoNote().body); l.unshift({text:v,done:false}); setTodos(l); renderMain(); $("#addTodo").focus(); } } });
  } else if(m.kind==="archive"){
    bar.innerHTML = `${backBtn}<span class="when"></span>`; renderArchive();
  } else if(m.kind==="anote"){
    const n = S.archive && S.archive[m.idx]; if(!n){ show({kind:"archive"}); return; }
    bar.innerHTML = `${backBtn}${m.from==="graph"?`<button class="keep" data-act="tograph">‹ Graphe</button>`:""}<span class="when">Archive Evernote${n.f?" · "+esc(n.f):""}</span><button class="keep" data-act="keep">Ramener dans mes notes</button>`;
    editor({title:n.t, body:n.b}, false);
  }
}
function setTodos(list){ const n = todoNote(); n.body = writeTodos(list); n.updated = Date.now(); save(n); renderSide(); }

/* écriture : la première ligne est le titre */
let dirty = false, commitT = null;
function scheduleCommit(){ clearTimeout(commitT); commitT = setTimeout(commit, 500); }
function commit(){
  clearTimeout(commitT); if(!dirty) return; dirty = false;
  const n = S.notes[S.main.id], t = $("#text"); if(!n || !t || t.readOnly) return;
  const v = t.value; if(!v.trim() && n.kind==="note") return;
  const i = v.indexOf("\n");
  n.title = (i<0?v:v.slice(0,i)).trim().replace(/^#+\s*/,"").slice(0,120) || (n.kind==="codes"?"Codes":"");
  n.body = i<0 ? "" : v.slice(i+1); n.updated = Date.now(); delete n._new;
  save(n); const w=$("#when"); if(w) w.textContent = fmtLong(n.updated);
  renderSide(); renderLinks();
}
function leaveNote(){
  if(!(S.main.kind==="note" || S.main.kind==="codes")) return;
  commit();
  const n = S.notes[S.main.id], t = $("#text");
  if(n && n.kind==="note" && t && !t.value.trim()){ if(n._new){ delete S.notes[n.id]; } else { n.deleted = true; n.updated = Date.now(); save(n); } }
}
function newNote(){
  leaveNote();
  const n = {id:uid("n"), kind:"note", title:"", body:"", pinned:false, created:Date.now(), updated:Date.now(), _new:true};
  S.notes[n.id] = n; S.main = {kind:"note", id:n.id}; renderMain(); renderSide(); setPane("main");
}
/* ===== Supprimer, annuler, raccourcis clavier, menu clic droit ===== */
let lastDel = null;
const visibleIds = () => [...document.querySelectorAll("#side [data-nid]")].map(b => b.dataset.nid);
function focusItem(id){ const b = id && document.querySelector(`#side [data-nid="${CSS.escape(id)}"]`); if(b){ b.focus({preventScroll:true}); b.scrollIntoView({block:"nearest"}); } }
function delNote(id){
  const n = S.notes[id]; if(!n || n.kind!=="note") return;
  const isCur = S.main.kind==="note" && S.main.id===id;
  if(isCur){ clearTimeout(commitT); if(dirty){ commit(); } dirty = false; }
  if(!n.title && !n.body && n._new){ delete S.notes[id]; if(isCur) newNote(); return; }
  const ids = visibleIds(), i = ids.indexOf(id), next = ids[i+1] || ids[i-1];
  lastDel = {...n}; delete lastDel._new;
  if(n._new) delete S.notes[id]; else { n.deleted = true; n.updated = Date.now(); save(n); }
  if(isCur){ if(next && innerWidth > 520){ S.main = {kind:"note", id:next}; renderMain(); } else { S.main = {kind:"note", id:null}; newNote(); if(innerWidth <= 520) setPane("list"); } }
  renderSide(); if(isCur && next) focusItem(next);
  toast("Note supprimée", "Annuler", undoDel, 6000);
}
function undoDel(){
  const c = lastDel; if(!c) return; lastDel = null;
  let n = S.notes[c.id];
  if(n){ n.deleted = false; n.updated = c.updated; }
  else { n = {...c, deleted:false, driveId:null, driveMod:null}; S.notes[n.id] = n; }
  save(n); show({kind:"note", id:n.id}); focusItem(n.id); toast("Note rétablie");
}
function pinNote(id){ const n = S.notes[id]; if(!n || n._new) return; n.pinned = !n.pinned; save(n); renderSide(); if(S.main.id===id) renderMain(); }
function dupNote(id){ const n = S.notes[id]; if(!n) return; commit();
  const c = {id:uid("n"), kind:"note", title:(n.title||"Note")+" (copie)", body:n.body||"", pinned:false, created:Date.now(), updated:Date.now()};
  save(c); show({kind:"note", id:c.id}); }
function closeMenu(){ const m = $("#ctx"); if(m) m.remove(); }
function openMenu(x, y, id){
  closeMenu(); const n = S.notes[id]; if(!n) return;
  const m = document.createElement("div"); m.id = "ctx"; m.className = "ctx";
  m.innerHTML = `<button data-m="open">Ouvrir</button><button data-m="pin">${n.pinned?"Désépingler":"Épingler"}</button><button data-m="dup">Dupliquer</button><button data-m="copy">Copier le texte</button><div class="sep"></div><button data-m="del" class="danger">Supprimer</button>`;
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + "px"; m.style.top = Math.min(y, innerHeight - r.height - 8) + "px";
  m.addEventListener("click", ev => { const a = ev.target.closest("[data-m]")?.dataset.m; if(!a) return; ev.stopPropagation(); closeMenu();
    if(a==="open") show({kind:"note", id});
    else if(a==="pin") pinNote(id);
    else if(a==="dup") dupNote(id);
    else if(a==="copy"){ navigator.clipboard?.writeText(fullText(n)).then(()=>toast("Texte copié"), ()=>toast("Copie impossible")); }
    else if(a==="del") delNote(id); });
}
$("#side").addEventListener("contextmenu", e => { const it = e.target.closest("[data-nid]"); if(!it) return; e.preventDefault(); openMenu(e.clientX, e.clientY, it.dataset.nid); });
// iPhone : appui long sur une note = même menu
let lpT = null;
$("#side").addEventListener("touchstart", e => { const it = e.target.closest("[data-nid]"); if(!it) return; const t = e.touches[0];
  lpT = setTimeout(() => { lpT = "fired"; openMenu(t.clientX, t.clientY, it.dataset.nid); navigator.vibrate?.(10); }, 550); }, {passive:true});
["touchend","touchmove","touchcancel"].forEach(ev => $("#side").addEventListener(ev, e => { if(lpT==="fired" && ev==="touchend"){ e.preventDefault(); } if(lpT!=="fired") clearTimeout(lpT); lpT = null; }));
document.addEventListener("click", e => { if(!e.target.closest("#ctx")) closeMenu(); });
addEventListener("blur", closeMenu); addEventListener("resize", closeMenu);
document.addEventListener("keydown", e => {
  const mod = e.metaKey || e.ctrlKey, k = e.key, kl = (k||"").toLowerCase();
  const inField = !!e.target.closest?.("textarea, input, [contenteditable=true]");
  if(k==="Escape" && $("#ctx")){ closeMenu(); return; }
  if(mod && kl==="n" && (e.altKey || !e.shiftKey)){ e.preventDefault(); newNote(); setTimeout(()=>$("#text")?.focus(), 30); return; }
  if(mod && kl==="g" && HIT.list.length){ e.preventDefault(); stepHit(e.shiftKey?-1:1); return; }
  if(mod && kl==="f" && !e.shiftKey){ e.preventDefault(); const q=$("#q"); setPane("list"); q.focus(); q.select(); return; }
  if(mod && kl==="p" && e.shiftKey){ if(S.main.kind==="note" && S.main.id){ e.preventDefault(); commit(); pinNote(S.main.id); } return; }
  if(mod && kl==="d" && !inField){ if(S.main.kind==="note" && S.main.id){ e.preventDefault(); dupNote(S.main.id); } return; }
  if(mod && kl==="z" && !e.shiftKey && !inField && lastDel){ e.preventDefault(); undoDel(); return; }
  if(inField){
    if(k==="Escape" && e.target.id==="q"){ e.target.value=""; S.q=""; renderSide(); markHits(false); e.target.blur(); }
    if(k==="Enter" && e.target.id==="q" && HIT.list.length){ e.preventDefault(); stepHit(e.shiftKey?-1:1); }
    else if(k==="Escape" && e.target.id==="text"){ e.target.blur(); focusItem(S.main.id); }
    return; }
  const item = e.target.closest?.("[data-nid]");
  const onPage = e.target===document.body || !!e.target.closest?.("#page, #bar");
  const cur = item ? item.dataset.nid : (onPage && S.main.kind==="note" ? S.main.id : null);
  if((k==="Backspace" || k==="Delete") && cur && S.notes[cur] && !S.notes[cur]._new){ e.preventDefault(); delNote(cur); return; }
  if(k==="ArrowDown" || k==="ArrowUp"){ const ids = visibleIds(); if(!ids.length) return; let i = ids.indexOf(cur);
    i = i<0 ? 0 : Math.max(0, Math.min(ids.length-1, i + (k==="ArrowDown"?1:-1)));
    e.preventDefault(); if(ids[i]!==S.main.id) show({kind:"note", id:ids[i]}); focusItem(ids[i]); return; }
  if(k==="Enter" && item && S.notes[cur]){ e.preventDefault(); if(S.main.id!==cur) show({kind:"note", id:cur}); const t=$("#text"); if(t){ t.focus(); t.setSelectionRange(t.value.length, t.value.length); } return; }
});

const findByTitle = t => { t = t.split("|")[0].split("#")[0].trim().toLowerCase(); return plainNotes().find(n => (n.title||"").toLowerCase() === t); };

/* ===== Liens entre les notes : #tags, [[liens]], titres cités et mots partagés (comme Obsidian) ===== */
const STOP = new Set(("aussi autre autres avant avec avez avoir avons bien cela celle celles celui cette ceux chez comme comment dans depuis donc dont elle elles encore entre etre être fait faire faut font hors ici leur leurs lors mais même meme mieux moins nous notre nos pour plus peut peux pouvoir puis quand quel quelle quelles quels que qui quoi sans sera serait ses son sont sous suis tout tous toute toutes très tres trop une vers vous votre vos alors après apres assez avait avoir chaque chose choses ceci ainsi jamais rien deja déjà dire dit fois juste mettre peu pas parce pendant point pourquoi quelque quelques sinon soit tant tellement voir vraiment ça cest c'est qu'il qu'on qu'elle jusqu'à jusqu aujourd'hui aujourdhui demain hier matin soir lundi mardi mercredi jeudi vendredi samedi dimanche janvier fevrier février mars avril juin juillet aout août septembre octobre novembre decembre décembre heure heures jour jours semaine mois annee année ans bonjour merci cordialement salut bonne bonnes besoin envoyer avoir aller vais va allons etait était étaient sommes avez fera ferai pourra pourrait doit dois devrait veux veut voulons that this with from have your will what when there their they them about would could should just been were then than into also only some more very other which https http www com html gmail beaucoup deux trois quatre cinq durant moment moments temps date dates page pages titre texte test code prochaine prochain peut-on peut-etre peut-être euros mail mails entree entrée enlever ecrire écrire question questions appel appels nouvelles nouveau nouvelle nouveaux visite chose personne personnes partie premier premiere première dernier derniere dernière faudrait pourrait idee idée idees idées exemple lien liens envoi envoye envoyé semaines rendez-vous merci voila voilà suite debut début eric éric minh cuong castaing filename jpeg jpg png pdf heic source unknown untitled sans-titre email numero numéro telephone téléphone tel demander appeler appeller ieme gros fort haut cote côté lent main ".split(" ")).map(w=>w.normalize("NFD").replace(/[̀-ͯ]/g,"")));
const fold = w => w.toLowerCase().replace(/\u2019/g,"'").normalize("NFD").replace(/[̀-ͯ]/g,"");
let GD = null;
function graphData(){
  const ns = plainNotes();
  const sig = ns.length + ":" + ns.reduce((a,n)=>a + (n.updated||0) % 1e7, 0);
  if(GD && GD.sig === sig) return GD;
  const docs = ns.map(n => {
    const raw = fullText(n).replace(/^---\n[\s\S]*?\n---\n?/, m => m.replace(/[:\-\[\],]/g," "))   // garde les tags du front-matter
      .replace(/https?:\/\/\S+|\S+@\S+\.\S+/g," ");
    const tags = new Set([...raw.matchAll(/(?:^|[\s(])#([\p{L}\p{N}_\-/]*\p{L}[\p{L}\p{N}_\-/]*)/gu)].map(m=>fold(m[1])));
    const wl = new Set([...raw.matchAll(/\[\[([^\]|#]+)/g)].map(m=>fold(m[1].trim())));
    const counts = new Map(), forms = new Map();
    for(const m of raw.matchAll(/[\p{L}][\p{L}'’-]{3,}/gu)){
      let w = m[0].replace(/^[ldjmnst]['’]/i,"").replace(/['’-]+$/,""); if(w.length < 4) continue;
      const f = fold(w); if(STOP.has(f)) continue;
      counts.set(f, (counts.get(f)||0) + 1);
      const fm = forms.get(f) || new Map(); fm.set(w, (fm.get(w)||0)+1); forms.set(f, fm);
    }
    return {n, id:n.id, title:n.title||"Sans titre", ft:fold(n.title||""), text:fold(raw), tags, wl, counts, forms};
  });
  const N = docs.length, df = new Map();
  docs.forEach(d => d.counts.forEach((_,w) => df.set(w, (df.get(w)||0)+1)));
  const maxDf = Math.max(3, Math.round(N*0.25));
  const terms = new Map();   // clé -> {key,label,tag,ids:Set}
  const addTerm = (key, label, tag, id) => { let t = terms.get(key); if(!t) terms.set(key, t = {key, label, tag, ids:new Set()}); t.ids.add(id); };
  const bestForm = (d, w) => [...d.forms.get(w)].sort((a,b)=>b[1]-a[1])[0][0];
  docs.forEach(d => {
    d.tags.forEach(t => addTerm("#"+t, "#"+t, true, d.id));
    const tot = [...d.counts.values()].reduce((a,b)=>a+b,0) || 1;
    [...d.counts].filter(([w]) => { const x = df.get(w); return x >= 2 && x <= maxDf; })
      .map(([w,c]) => { const cap = /^\p{Lu}/u.test(bestForm(d,w)) ? 1.6 : 1; return [w, (c/tot) * Math.log(N/df.get(w)) * cap]; })
      .sort((a,b)=>b[1]-a[1]).slice(0, 6)
      .forEach(([w]) => addTerm(w, bestForm(d,w), false, d.id));
  });
  // libellé : la graphie la plus fréquente toutes notes confondues
  terms.forEach(t => { if(t.tag) return; const all = new Map(); docs.forEach(d => { const fm = d.forms.get(t.key); if(fm) fm.forEach((c,f)=>all.set(f,(all.get(f)||0)+c)); }); if(all.size) t.label = [...all].sort((a,b)=>b[1]-a[1])[0][0]; });
  [...terms].forEach(([k,t]) => { if(t.ids.size < 2) terms.delete(k); });   // un mot ne relie que s'il touche au moins deux notes
  // liens entre notes : [[lien]] et titre d'une autre note cité dans le texte
  const titled = docs.filter(d => d.ft.length >= 3 && !/^sans titre|^\d[\d\s\-\/.]*$/.test(d.ft) && !STOP.has(d.ft) && d.ft.length <= 60);
  const pairs = new Set();
  docs.forEach(d => {
    titled.forEach(o => { if(o === d) return;
      const re = new RegExp("(^|[^\\p{L}\\p{N}])" + o.ft.replace(/[.*+?^${}()|[\]\\]/g,"\\$&") + "($|[^\\p{L}\\p{N}])", "u");
      if(d.wl.has(o.ft) || re.test(d.text.slice(d.ft.length))) pairs.add(d.id + "\u0001" + o.id); });
  });
  const links = [...pairs].map(p => p.split("\u0001"));
  const byId = new Map(docs.map(d=>[d.id,d]));
  return GD = {sig, docs, byId, terms, links};
}
function noteLinks(id){
  const g = graphData(), out = new Set(), back = new Set();
  g.links.forEach(([a,b]) => { if(a===id) out.add(b); if(b===id) back.add(a); });
  const words = [...g.terms.values()].filter(t => t.ids.has(id)).sort((a,b)=>(b.tag-a.tag) || (b.ids.size-a.ids.size));
  return {out, back, words};
}

/* sous chaque note : notes liées et mots qui la relient */
function renderLinks(){
  const el = $("#links"), t = $("#text"); if(!el || !t) return;
  const n = S.notes[S.main.id];
  const wl = [...new Set([...t.value.matchAll(/\[\[([^\]]+)\]\]/g)].map(m=>m[1]))].map(l=>findByTitle(l)).filter(Boolean);
  if(!n || n.kind!=="note"){ el.innerHTML = ""; return; }
  const {out, back, words} = noteLinks(n.id);
  wl.forEach(x => out.add(x.id));
  const rel = [...new Set([...out, ...back])].filter(id => id!==n.id && S.notes[id] && !S.notes[id].deleted);
  let h = "";
  if(rel.length) h += `<div class="lk"><span>Notes liées</span>${rel.map(id=>`<button data-open="${esc(id)}">${esc(S.notes[id].title||"Sans titre")}</button>`).join("")}</div>`;
  if(words.length) h += `<div class="lk"><span>Mots</span>${words.slice(0,14).map(w=>`<button class="wd ${w.tag?"tag":""}" data-term="${esc(w.key)}">${esc(w.label)} <i>${w.ids.size}</i></button>`).join("")}</div>`;
  el.innerHTML = h;
}

/* ===== Vue Graphe / Nuage ===== */
S.gview = "graph"; S.gterm = null; S.gscope = "notes";
let GS = null;   // simulation en cours
let AG = null;   // graphe de l'archive Evernote (calculé une fois, gardé sur l'appareil)
const curData = () => S.gscope==="archive" ? AG : graphData();

/* Archive Evernote : mots caractéristiques de chaque note, puis réseau des mots qui reviennent ensemble */
async function archGraph(progress){
  await loadArchive(); const A = S.archive || []; const mod = (await kvGet("archMod")) || String(A.length);
  if(AG && AG.mod === mod) return AG;
  const c = await kvGet("archGraph");
  if(c && c.v === 3 && c.mod === mod){ AG = {mod, archive:true, terms:new Map(c.terms.map(([key,label,ids]) => [key, {key, label, tag:false, ids:new Set(ids)}])), edges:c.edges, n:A.length}; return AG; }
  const N = A.length, df = new Map(), per = new Array(N), forms = new Map();
  for(let i=0; i<N; i++){
    const n = A[i], raw = ((n.t||"") + "\n" + (n.b||"")).slice(0, 20000).replace(/https?:\/\/\S+|\S+@\S+\.\S+/g," ");
    const counts = new Map();
    for(const m of raw.matchAll(/[\p{L}][\p{L}'’-]{3,}/gu)){
      let w = m[0].replace(/^[ldjmnst]['’]/i,"").replace(/['’-]+$/,""); if(w.length < 4) continue;
      const f = fold(w); if(STOP.has(f)) continue;
      counts.set(f, (counts.get(f)||0) + 1); const k = f + "\u0001" + w; forms.set(k, (forms.get(k)||0) + 1);
    }
    per[i] = counts; counts.forEach((_,w) => df.set(w, (df.get(w)||0) + 1));
    if(i % 250 === 0){ progress && progress(i/N); await sleep(0); }
  }
  const maxDf = Math.max(5, N*0.06), top = new Array(N), weight = new Map();
  for(let i=0; i<N; i++){
    const counts = per[i]; let tot = 0; counts.forEach(c => tot += c); tot = tot || 1;
    const best = [];
    counts.forEach((c,w) => { const x = df.get(w); if(x < 3 || x > maxDf) return; best.push([w, (c/tot) * Math.log(N/x)]); });
    best.sort((a,b)=>b[1]-a[1]); top[i] = best.slice(0, 6).map(x=>x[0]);
    top[i].forEach(w => weight.set(w, (weight.get(w)||0) + 1)); per[i] = null;
  }
  const kept = [...weight].filter(([,c]) => c >= 3).sort((a,b)=>b[1]-a[1]).slice(0, 240).map(x=>x[0]);
  const keep = new Set(kept), terms = new Map(), label = new Map();
  forms.forEach((c,k) => { const [f,w] = k.split("\u0001"); if(!keep.has(f)) return; const b = label.get(f); if(!b || c > b[1]) label.set(f, [w,c]); });
  kept.forEach(w => terms.set(w, {key:w, label:(label.get(w)||[w])[0], tag:false, ids:new Set()}));
  const co = new Map();
  top.forEach((ws, i) => { const k = ws.filter(w => keep.has(w)); k.forEach(w => terms.get(w).ids.add(i));
    for(let a=0; a<k.length; a++) for(let b=a+1; b<k.length; b++){ const key = k[a] < k[b] ? k[a]+"\u0001"+k[b] : k[b]+"\u0001"+k[a]; co.set(key, (co.get(key)||0) + 1); } });
  const byTerm = new Map(); co.forEach((c,key) => { if(c < 2) return; const [a,b] = key.split("\u0001"); [a,b].forEach(t => { if(!byTerm.has(t)) byTerm.set(t, []); byTerm.get(t).push([key,c]); }); });
  const ek = new Set(); byTerm.forEach(list => list.sort((x,y)=>y[1]-x[1]).slice(0, 4).forEach(([key]) => ek.add(key)));
  const edges = [...ek].map(key => { const [a,b] = key.split("\u0001"); return [a, b, co.get(key)]; });
  AG = {mod, archive:true, terms, edges, n:N};
  kvSet("archGraph", {v:3, mod, terms:[...terms.values()].map(t => [t.key, t.label, [...t.ids]]), edges}).catch(()=>{});
  return AG;
}

/* modèles pour le dessin : nœuds + liens */
function notesModel(g){
  const nodes = [], edges = [];
  g.docs.forEach(d => nodes.push({key:"n:"+d.id, type:"note", id:d.id, label:d.title}));
  g.terms.forEach(t => nodes.push({key:"t:"+t.key, type:"term", term:t.key, label:t.label, tag:t.tag, w:t.ids.size}));
  g.terms.forEach(t => t.ids.forEach(id => edges.push(["n:"+id, "t:"+t.key, 60])));
  g.links.forEach(([a,b]) => edges.push(["n:"+a, "n:"+b, 80]));
  return {nodes, edges};
}
function archModel(ag){
  const nodes = [...ag.terms.values()].map(t => ({key:"t:"+t.key, type:"term", term:t.key, label:t.label, w:t.ids.size}));
  const edges = ag.edges.map(([a,b]) => ["t:"+a, "t:"+b, 90]);
  return {nodes, edges};
}

async function renderGraph(){
  $("#bar").innerHTML = `${backBtn}<span class="when"></span>`;
  const chip = (attr, val, cur, txt) => `<button class="chip" data-${attr}="${val}" aria-pressed="${cur===val}">${txt}</button>`;
  const top = note => `<div class="gtop"><div class="chips">${chip("gscope","notes",S.gscope,"Mes notes")}${chip("gscope","archive",S.gscope,"Archive Evernote")}</div><div class="chips">${chip("gview","graph",S.gview,"Graphe")}${chip("gview","cloud",S.gview,"Nuage de mots")}</div><span class="gnote">${note}</span></div>`;
  if(S.gscope==="archive" && !(AG && AG.mod === ((await kvGet("archMod")) || String((S.archive||[]).length)) )){
    stopGraph();
    $("#page").innerHTML = top("") + `<div class="empty" id="gwait">Lecture de l'archive Evernote…</div>`;
    await loadArchive();
    if(!S.archive.length){ $("#gwait").innerHTML = `L'archive Evernote n'est pas encore sur cet appareil.`; return; }
    await archGraph(f => { const w = $("#gwait"); if(w) w.textContent = `Lecture de l'archive Evernote… ${Math.round(f*100)} %`; });
    if(S.main.kind !== "graph" || S.gscope !== "archive") return;
  }
  const D = curData();
  const info = S.gscope==="archive" ? `${D.n} notes · ${D.terms.size} mots · ${D.edges.length} liens entre mots` : `${D.docs.length} notes · ${D.terms.size} mots · ${D.links.length} liens`;
  $("#page").innerHTML = top(info) + (S.gview==="graph" ? `<div class="gwrap"><canvas id="gcv"></canvas></div>` : `<div class="cloud" id="cloud"></div>`) + `<div id="gpanel"></div>`;
  if(S.gview==="graph") startGraph(S.gscope==="archive" ? archModel(D) : notesModel(D)); else { stopGraph(); renderCloud(D); }
  renderGPanel();
}
function renderCloud(D){
  const ts = [...D.terms.values()]; if(!ts.length){ $("#cloud").innerHTML = `<div class="empty">Pas encore assez de notes reliées.</div>`; return; }
  const mx = Math.max(...ts.map(t=>t.ids.size)), mn = Math.min(...ts.map(t=>t.ids.size));
  ts.sort((a,b)=>a.label.localeCompare(b.label,"fr",{sensitivity:"base"}));
  $("#cloud").innerHTML = ts.map(t => { const r = mx>mn ? (t.ids.size-mn)/(mx-mn) : .5;
    return `<button class="cw ${t.tag?"tag":""} ${S.gterm===t.key?"on":""}" data-term="${esc(t.key)}" style="font-size:${(13+Math.sqrt(r)*20).toFixed(1)}px;opacity:${(.55+r*.45).toFixed(2)}">${esc(t.label)}</button>`; }).join(" ");
}
function renderGPanel(){
  const p = $("#gpanel"); if(!p) return;
  const D = curData(), t = D && S.gterm && D.terms.get(S.gterm);
  if(!t){ p.innerHTML = `<div class="hint">${S.gview==="graph" ? (S.gscope==="archive" ? "Chaque point est un mot qui revient dans tes notes Evernote ; deux mots sont reliés quand ils reviennent souvent dans les mêmes notes. Touche un mot pour voir ses notes." : "Touche un mot pour voir les notes qu'il relie, touche une note pour l'ouvrir.") + " Fais glisser pour déplacer, pince ou molette pour zoomer." : "Plus un mot est gros, plus il relie de notes. Touche un mot pour voir ses notes."}</div>`; return; }
  if(S.gscope==="archive"){
    const A = S.archive || [], ids = [...t.ids].filter(i=>A[i]).sort((a,b)=>(A[b].u||0)-(A[a].u||0));
    p.innerHTML = `<h3>${esc(t.label)} <span>${ids.length} notes Evernote</span></h3>` + ids.slice(0,200).map(i=>{ const n=A[i]; return `<button class="arow" data-aid="${i}"><div class="t">${esc(n.t||"Sans titre")}</div><div class="s">${esc(fmtShort(n.u))} · ${esc(n.f||"")} — ${esc((n.b||"").replace(/\s+/g," ").slice(0,100))}</div></button>`; }).join("");
    return;
  }
  const ids = [...t.ids].filter(id=>S.notes[id]).sort((a,b)=>S.notes[b].updated-S.notes[a].updated);
  p.innerHTML = `<h3>${esc(t.label)} <span>${ids.length} notes</span></h3>` + ids.map(id=>{ const n=S.notes[id]; return `<button class="arow" data-open="${esc(id)}"><div class="t">${esc(n.title||"Sans titre")}</div><div class="s">${esc(fmtShort(n.updated))} — ${esc(snippet(n))}</div></button>`; }).join("");
}
function stopGraph(){ if(GS){ cancelAnimationFrame(GS.raf); GS.ro && GS.ro.disconnect(); GS = null; } }
function startGraph(model){
  stopGraph();
  const cv = $("#gcv"), ctx = cv.getContext("2d");
  const nodes = [], idx = new Map();
  model.nodes.forEach(o => { o.x = (Math.random()-.5)*400; o.y = (Math.random()-.5)*400; o.vx = 0; o.vy = 0; o.nb = new Set(); idx.set(o.key, nodes.length); nodes.push(o); });
  const edges = [];
  model.edges.forEach(([a,b,len]) => { const i=idx.get(a), j=idx.get(b); if(i==null||j==null||i===j) return; edges.push([i,j,len]); nodes[i].nb.add(j); nodes[j].nb.add(i); });
  const maxW = Math.max(1, ...nodes.filter(o=>o.type==="term").map(o=>o.w));
  nodes.forEach(o => { if(o.type==="term") o.rel = o.w/maxW; });
  nodes.forEach(o => o.r = o.type==="term" ? 3.5 + Math.sqrt(o.rel)*9 : 3.2 + Math.min(4, o.nb.size*.5));
  const st = GS = {nodes, edges, view:{x:0,y:0,k:1}, alpha:1, hover:-1, drag:null, raf:0, ptrs:new Map()};
  const tick = () => {
    const n = nodes.length, a = st.alpha;
    for(let i=0;i<n;i++){ const p=nodes[i]; for(let j=i+1;j<n;j++){ const q=nodes[j]; let dx=p.x-q.x, dy=p.y-q.y, d2=dx*dx+dy*dy||.01; if(d2>250000) continue; const f=1400*a/d2; dx*=f; dy*=f; p.vx+=dx; p.vy+=dy; q.vx-=dx; q.vy-=dy; } }
    for(const [i,j,len] of edges){ const p=nodes[i], q=nodes[j]; const dx=q.x-p.x, dy=q.y-p.y, d=Math.sqrt(dx*dx+dy*dy)||.01, f=(d-len)/d*.06*a; p.vx+=dx*f; p.vy+=dy*f; q.vx-=dx*f; q.vy-=dy*f; }
    for(const p of nodes){ p.vx -= p.x*.008*a; p.vy -= p.y*.008*a; if(p===st.drag) { p.vx=p.vy=0; continue; } p.vx*=.6; p.vy*=.6; p.x+=p.vx; p.y+=p.vy; }
  };
  for(let i=0;i<220;i++){ tick(); st.alpha = Math.max(.08, st.alpha*.985); }
  const css = () => { const s = getComputedStyle(document.documentElement); return k => s.getPropertyValue(k).trim(); };
  const size = () => { const r = cv.getBoundingClientRect(), dpr = devicePixelRatio||1; cv.width = r.width*dpr; cv.height = r.height*dpr; st.W=r.width; st.H=r.height; st.dpr=dpr; };
  const fit = (only) => { const q = (arr,f) => { const v=[...arr].sort((a,b)=>a-b); return v[Math.max(0,Math.min(v.length-1,Math.round(f*(v.length-1))))]; }; const pts = only || nodes.filter(p=>p.nb.size); const xs=pts.map(p=>p.x), ys=pts.map(p=>p.y); if(!xs.length) return; const lo = only ? 0 : .04, x0=q(xs,lo),x1=q(xs,1-lo),y0=q(ys,lo),y1=q(ys,1-lo);
    const k = Math.min(st.W/((x1-x0)||1), st.H/((y1-y0)||1))*(only?.7:.9); st.view.k = Math.max(.15, Math.min(only?1.6:2, k)); st.view.x = st.W/2 - (x0+x1)/2*st.view.k; st.view.y = st.H/2 - (y0+y1)/2*st.view.k; };
  const place = () => { if(S.gterm && idx.has("t:"+S.gterm)){ const i = idx.get("t:"+S.gterm); fit([nodes[i], ...[...nodes[i].nb].map(j=>nodes[j])]); } else fit(); };
  size(); place();
  st.ro = new ResizeObserver(() => { size(); if(!st.touched) place(); }); st.ro.observe(cv);
  const sel = () => S.gterm ? idx.get("t:"+S.gterm) ?? -1 : -1;
  const draw = () => {
    const C = css(), v = st.view; ctx.setTransform(st.dpr,0,0,st.dpr,0,0); ctx.clearRect(0,0,st.W,st.H);
    ctx.translate(v.x, v.y); ctx.scale(v.k, v.k);
    const focus = st.hover >= 0 ? st.hover : sel(); const near = focus >= 0 ? nodes[focus].nb : null;
    const on = i => focus < 0 || i === focus || near.has(i);
    ctx.lineWidth = 1/v.k; const rs = Math.pow(Math.max(1, 1/v.k), .75);
    for(const [i,j] of edges){ const hl = focus>=0 && (i===focus||j===focus); ctx.strokeStyle = hl ? C("--accent") : C("--line"); ctx.globalAlpha = focus<0 ? .9 : hl ? 1 : .25; ctx.beginPath(); ctx.moveTo(nodes[i].x,nodes[i].y); ctx.lineTo(nodes[j].x,nodes[j].y); ctx.stroke(); }
    nodes.forEach((p,i) => { ctx.globalAlpha = on(i) ? 1 : .18; ctx.fillStyle = p.type==="term" ? C("--accent") : C("--mute"); if(p.type==="note" && i===focus) ctx.fillStyle = C("--ink");
      ctx.beginPath(); ctx.arc(p.x,p.y,p.r*rs,0,7); ctx.fill(); });
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    nodes.forEach((p,i) => { const show = focus>=0 ? on(i) && (p.type==="term" || i===focus || v.k>.6 || nodes[focus].type==="term") : p.type==="term" ? p.rel >= (st.W<600 ? .4 : .3) - (v.k - .4)*.8 : v.k>1.3;
      if(!show) return; ctx.globalAlpha = on(i) ? 1 : .15;
      ctx.font = `${p.type==="term" ? 600 : 400} ${(p.type==="term" ? 11 + p.rel*6 : 10.5)/Math.min(v.k, 1.4)}px -apple-system,Helvetica,Arial,sans-serif`;
      ctx.fillStyle = p.type==="term" ? C("--ink") : C("--mute"); ctx.fillText(p.label.length>34 ? p.label.slice(0,32)+"…" : p.label, p.x, p.y+p.r*rs+2/v.k); });
    ctx.globalAlpha = 1;
  };
  const loop = () => { if(st.alpha > .02 || st.drag){ tick(); st.alpha *= .985; } draw(); st.raf = requestAnimationFrame(loop); };
  loop();
  const world = (cx, cy) => [(cx - st.view.x)/st.view.k, (cy - st.view.y)/st.view.k];
  const hit = (cx, cy) => { const [x,y] = world(cx,cy); let best=-1, bd=1e9; nodes.forEach((p,i)=>{ const d=Math.hypot(p.x-x,p.y-y); if(d < p.r*Math.pow(Math.max(1,1/st.view.k),.75)+8/st.view.k && d<bd){ bd=d; best=i; } }); return best; };
  const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX-r.left, e.clientY-r.top]; };
  cv.addEventListener("pointerdown", e => { st.touched = true; cv.setPointerCapture(e.pointerId); const [cx,cy]=pos(e); st.ptrs.set(e.pointerId,[cx,cy]);
    if(st.ptrs.size===2){ st.drag=null; st.pan=null; const [a,b]=[...st.ptrs.values()]; st.pinch={d:Math.hypot(a[0]-b[0],a[1]-b[1]), k:st.view.k, mx:(a[0]+b[0])/2, my:(a[1]+b[1])/2, vx:st.view.x, vy:st.view.y}; return; }
    const i = hit(cx,cy); st.down={cx,cy,i,moved:false};
    if(i>=0){ st.drag = nodes[i]; st.alpha = Math.max(st.alpha,.3); } else st.pan = {cx,cy,x:st.view.x,y:st.view.y}; });
  cv.addEventListener("pointermove", e => { const [cx,cy]=pos(e);
    if(st.ptrs.has(e.pointerId)) st.ptrs.set(e.pointerId,[cx,cy]);
    if(st.pinch && st.ptrs.size===2){ const [a,b]=[...st.ptrs.values()], d=Math.hypot(a[0]-b[0],a[1]-b[1]), k=Math.max(.1,Math.min(5,st.pinch.k*d/st.pinch.d)), P=st.pinch;
      st.view.k=k; st.view.x=P.mx-(P.mx-P.vx)*k/P.k; st.view.y=P.my-(P.my-P.vy)*k/P.k; return; }
    if(st.down && Math.hypot(cx-st.down.cx, cy-st.down.cy) > 4) st.down.moved = true;
    if(st.drag && st.down && st.down.moved){ const [x,y]=world(cx,cy); st.drag.x=x; st.drag.y=y; st.alpha=Math.max(st.alpha,.25); return; }
    if(st.pan){ st.view.x = st.pan.x + cx-st.pan.cx; st.view.y = st.pan.y + cy-st.pan.cy; return; }
    if(e.pointerType==="mouse"){ const h=hit(cx,cy); if(h!==st.hover){ st.hover=h; cv.style.cursor = h>=0 ? "pointer" : "grab"; } } });
  const up = e => { st.ptrs.delete(e.pointerId); if(st.ptrs.size<2) st.pinch=null;
    const d = st.down; st.down=null; st.drag=null; st.pan=null; if(!d || d.moved || e.type==="pointercancel") return;
    if(d.i<0){ if(S.gterm){ S.gterm=null; renderGPanel(); } return; }
    const p = nodes[d.i]; if(p.type==="note"){ show({kind:"note", id:p.id}); return; }
    S.gterm = S.gterm===p.term ? null : p.term; renderGPanel(); };
  cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
  cv.addEventListener("pointerleave", () => { if(st.hover>=0){ st.hover=-1; } });
  cv.addEventListener("wheel", e => { e.preventDefault(); st.touched = true; const [cx,cy]=pos(e); const k0=st.view.k, k=Math.max(.1,Math.min(5,k0*Math.exp(-e.deltaY*(e.ctrlKey?.01:.0015))));
    st.view.x = cx-(cx-st.view.x)*k/k0; st.view.y = cy-(cy-st.view.y)*k/k0; st.view.k=k; }, {passive:false});
  st.focusTerm = () => { st.touched = false; place(); };
}
function openTerm(key){ S.gterm = key; if(S.main.kind==="graph"){ if(S.gview==="cloud") renderCloud(curData()); renderGPanel(); GS && GS.focusTerm && GS.focusTerm(key); } else { S.gscope = "notes"; show({kind:"graph"}); } }

$("#bar").addEventListener("click", e => {
  const b = e.target.closest("[data-act]"); if(!b) return; const a = b.dataset.act;
  if(a==="back"){ leaveNote(); if(S.main.kind==="anote"){ S.main={kind:S.main.from==="graph"?"graph":"archive"}; renderMain(); } else { renderSide(); setPane("list"); } return; }
  if(a==="new"){ newNote(); return; }
  if(a==="tograph"){ show({kind:"graph"}); return; }
  if(a==="pin"){ commit(); const n=S.notes[S.main.id]; if(!n || n._new){ toast("Écris d'abord quelque chose"); return; } n.pinned=!n.pinned; save(n); renderMain(); renderSide(); return; }
  if(a==="del"){ delNote(S.main.id); return; }
  if(a==="keep"){ const x=S.archive[S.main.idx]; const n={id:uid("n"), kind:"note", title:x.t||"", body:x.b||"", pinned:false, created:x.u||Date.now(), updated:Date.now()};
    save(n); toast("Copiée dans tes notes"); S.main={kind:"note", id:n.id}; renderMain(); renderSide(); }
});
$("#page").addEventListener("click", e => {
  const o = e.target.closest("[data-open]"); if(o){ show({kind:"note", id:o.dataset.open}); return; }
  const tm = e.target.closest("[data-term]"); if(tm){ openTerm(tm.dataset.term); return; }
  const gv = e.target.closest("[data-gview]"); if(gv){ S.gview = gv.dataset.gview; renderGraph(); return; }
  const gsc = e.target.closest("[data-gscope]"); if(gsc){ if(S.gscope!==gsc.dataset.gscope){ S.gscope = gsc.dataset.gscope; S.gterm = null; } renderGraph(); return; }
  const tr = e.target.closest("[data-ti]");
  if(tr){ const i=+tr.dataset.ti, a=e.target.closest("[data-act]")?.dataset.act, l=parseTodos(todoNote().body), t=l.find(x=>x.i===i); if(!t) return;
    if(a==="toggle"){ t.done=!t.done; setTodos(l); renderMain(); }
    else if(a==="tdel"){ setTodos(l.filter(x=>x!==t)); renderMain(); }
    return; }
  const a = e.target.closest("[data-act]")?.dataset.act;
  if(a==="import"){ $("#fileIn").click(); return; }
  if(a==="amore"){ S.archShow += 300; renderArchive(); return; }
  const af = e.target.closest("[data-afolder]"); if(af){ S.afolder=af.dataset.afolder; S.archShow=150; renderArchive(); return; }
  const ar = e.target.closest("[data-aid]"); if(ar){ S.main={kind:"anote", idx:+ar.dataset.aid, from:S.main.kind==="graph"?"graph":null}; renderMain(); $(".page").scrollTop=0; }
});
$("#page").addEventListener("focusout", e => {
  if(e.target.dataset && e.target.dataset.act==="edit"){ const i=+e.target.closest("[data-ti]").dataset.ti, l=parseTodos(todoNote().body), t=l.find(x=>x.i===i), v=e.target.innerText.trim();
    if(!t) return; if(!v) setTodos(l.filter(x=>x!==t)); else if(v!==t.text){ t.text=v; setTodos(l); } }
});
$("#page").addEventListener("keydown", e => { if(e.target.dataset && e.target.dataset.act==="edit" && e.key==="Enter"){ e.preventDefault(); e.target.blur(); } });
addEventListener("keydown", e => { if((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==="n"){ e.preventDefault(); newNote(); } });
addEventListener("pagehide", () => commit());
document.addEventListener("visibilitychange", () => { if(document.hidden){ commit(); syncSoon(0); } else syncSoon(500); });

/* ===== Archive Evernote (sur l'appareil seulement) ===== */
async function loadArchive(){ if(S.archive) return; S.archive = (await kvGet("archive")) || []; S.archCount = S.archive.length; }
function archMatches(q, folder){ q=sfold((q||"").trim());
  return (S.archive||[]).map((n,i)=>[n,i]).filter(([n]) => (!folder || (n.f||"").split(" / ")[0]===folder) && (!q || (n._l || (n._l=sfold(n.t+"\n"+n.b+"\n"+n.f))).includes(q))); }
async function renderArchive(){
  await loadArchive(); const page = $("#page");
  if(!S.archive.length){ page.innerHTML = `<h2>Archive Evernote</h2><div class="empty">Pas encore sur cet appareil.<br><br><button class="pill primary" data-act="import">Importer le fichier de notes</button></div>`; return; }
  const folders = [...new Set(S.archive.map(n=>(n.f||"").split(" / ")[0]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"fr"));
  const m = archMatches("", S.afolder);
  page.innerHTML = `<h2>Archive Evernote</h2><div class="chips"><button class="chip" data-afolder="" aria-pressed="${!S.afolder}">Tout</button>${folders.map(f=>`<button class="chip" data-afolder="${esc(f)}" aria-pressed="${S.afolder===f}">${esc(f)}</button>`).join("")}</div>` +
    m.slice(0,S.archShow).map(([n,i])=>`<button class="arow" data-aid="${i}"><div class="t">${esc(n.t||"Sans titre")}</div><div class="s">${esc(fmtShort(n.u))} · ${esc(n.f||"")} — ${esc((n.b||"").replace(/\s+/g," ").slice(0,100))}</div></button>`).join("") +
    (m.length>S.archShow ? `<div class="hint"><button class="pill" data-act="amore">Afficher plus (${m.length-S.archShow})</button></div>` : "") +
    `<div class="hint">Pour chercher dans l'archive, utilise la recherche à gauche.</div>`;
}

/* ===== Import d'un fichier préparé (notes + codes + à faire + archive) ===== */
$("#fileIn").addEventListener("change", async e => {
  const f = e.target.files[0]; e.target.value = ""; if(!f) return;
  status("Lecture du fichier…", "off");
  let d; try{ d = JSON.parse(await f.text()); }catch(_){ toast("Fichier illisible"); setStatus(); return; }
  const have = new Set(live().map(n => n.src).filter(Boolean)), add = [];
  const already = plainNotes().length > 0;   // carnet déjà rempli (par le Drive) : on ne prend que l'archive
  for(const x of (already ? [] : (d.notes||[]))){ if(have.has(x.src)) continue;
    add.push({id:uid("n"), kind:"note", title:x.title, body:x.body||"", pinned:!!x.pinned, created:x.created||Date.now(), updated:x.updated||Date.now(), src:x.src, dirty:true}); }
  if(d.codes){ const c = special("codes","Codes"); if(!c.body.trim()){ c.body = d.codes; c.updated = Date.now(); c.dirty = true; add.push(c); } }
  if(d.todo){ const t = todoNote(); if(!t.body.trim()){ t.body = d.todo; t.updated = Date.now(); t.dirty = true; add.push(t); } }
  for(const n of add) S.notes[n.id] = n;
  await dbPutMany(add);
  if(d.archive && d.archive.length){ S.archive = d.archive; S.archCount = d.archive.length; await kvSet("archive", d.archive); await kvSet("archMod", "local"); syncSoon(1000); }
  toast(`${add.length} notes ajoutées${d.archive?` · archive : ${d.archive.length}`:""}`);
  renderSide(); renderMain(); setStatus(); scheduleSync();
});

/* ===== Synchronisation Google Drive (via le relais Apps Script : jamais de reconnexion) ===== */
let syncErrMsg = "", syncing = false, syncT = null, lastSync = 0, syncErr = "";
(function readKey(){                       // lien d'installation : …/notes/#cle=XXXX (une fois par appareil)
  const m = location.hash.match(/cle=([\w-]+)/);
  if(m){ try{ localStorage.setItem("mn.key", m[1]); }catch(_){} history.replaceState(null, "", location.pathname); }
})();
const relayKey = () => localStorage.getItem("mn.key") || "";
const linked = () => !!(CONFIG.API && relayKey());
async function call(op, data={}){
  const r = await fetch(CONFIG.API, {method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify({...data, op, key:relayKey()})});
  if(!r.ok) throw new Error("http "+r.status);
  const j = await r.json();
  if(j.error) throw new Error(j.error);
  return j;
}
const safeName = t => (t||"Sans titre").replace(/[\/\\:*?"<>|]/g," ").replace(/\s+/g," ").trim().slice(0,100) || "Sans titre";
const fileName = n => n.kind==="codes" ? "Codes.md" : n.kind==="todo" ? "À faire.md" : safeName(n.title) + ".md";
const toItem = n => ({id:n.driveId||null, name:fileName(n), content: n.kind==="note" ? fullText(n) : (n.body||""), properties:{mnid:n.id, kind:n.kind, pinned:n.pinned?"1":"0", created:String(n.created||0)}});
function fromDrive(f){
  const pr = f.properties||{}, text = f.content||"";
  const kind = pr.kind || (f.name==="Codes.md"?"codes":f.name==="À faire.md"?"todo":"note");
  const n = {id: pr.mnid || uid("n"), kind, pinned: pr.pinned==="1", created: +pr.created || Date.parse(f.modifiedTime), updated: Date.parse(f.modifiedTime), driveId:f.id, driveMod:f.modifiedTime, dirty:false};
  if(kind==="note"){ const i=text.indexOf("\n"); n.title=(i<0?text:text.slice(0,i)).trim().replace(/^#+\s*/,"") || f.name.replace(/\.md$/,""); n.body=i<0?"":text.slice(i+1); }
  else { n.title = kind==="codes"?"Codes":"À faire"; n.body = text; }
  return n;
}
/* L'archive Evernote : un seul fichier sur le Drive, chargé une fois par appareil */
async function syncArchive(remote){
  const mod = await kvGet("archMod");
  if(remote && mod !== "local" && mod === remote.modifiedTime) return;
  if(remote && mod !== "local"){
    status("Réception de l'archive Evernote…", "off");
    const r = await call("archive-get"); let a = null; try{ a = JSON.parse(r.content||"null"); }catch(_){}
    if(Array.isArray(a)){ await kvSet("archive", a); await kvSet("archMod", r.modifiedTime); S.archive = null; S.archCount = a.length; renderSide(); if(S.main.kind==="archive") renderMain(); }
    return;
  }
  const a = (await kvGet("archive")) || [];
  if(!a.length || (!remote && mod && mod !== "local")) return;
  status("Envoi de l'archive Evernote…", "off");
  const r = await call("archive-put", {content: JSON.stringify(a)});
  if(r.modifiedTime) await kvSet("archMod", r.modifiedTime);
}
async function sync(){
  if(syncing || !navigator.onLine || !linked()){ setStatus(); return; }
  syncing = true; setStatus();
  try{
    // une fois : renvoyer toutes les notes pour que le relais connaisse leurs réglages (épinglée, type…)
    if(!(await kvGet("relay1"))){ Object.values(S.notes).forEach(n => { if(n.driveId && !n.deleted) n.dirty = true; }); await kvSet("relay1", 1); }
    // 1. ce qui a changé dans le Drive
    const known = {}; Object.values(S.notes).forEach(n => { if(n.driveId && n.driveMod) known[n.driveId] = n.driveMod; });
    const res = await call("pull", {known});
    const ids = new Set(res.ids||[]);
    const byDrive = {}; Object.values(S.notes).forEach(n => { if(n.driveId) byDrive[n.driveId]=n; });
    const changed = [];
    for(const f of (res.files||[])){
      const pr = f.properties||{};
      let local = byDrive[f.id] || (pr.mnid && S.notes[pr.mnid]);
      const kind = pr.kind || (f.name==="Codes.md"?"codes":f.name==="À faire.md"?"todo":"note");
      if(!local && kind!=="note") local = live().find(n=>n.kind===kind && !n.driveId);
      if(local && local.driveMod === f.modifiedTime) continue;
      const remote = fromDrive(f);
      if(local && !pr.kind){ remote.pinned = !!local.pinned; remote.created = local.created || remote.created; }
      // Codes / À faire encore vides ici : on prend simplement la version du Drive, jamais de conflit
      if(local && local.kind!=="note" && !(local.body||"").trim()) local.dirty = false;
      if(local && local.dirty){
        if(local.deleted) continue;
        if(fullText(local)===fullText(remote) || (local.kind!=="note" && local.body===remote.body)){ local.driveId=f.id; local.driveMod=f.modifiedTime; changed.push(local); continue; }
        const copy = {...remote, id:uid("n"), driveId:null, driveMod:null, kind:"note", title:(remote.title||"Note")+" (version du Drive)", dirty:true};
        if(remote.kind!=="note") copy.body = remote.body;
        S.notes[copy.id]=copy; changed.push(copy);
        local.driveId=f.id; local.driveMod=f.modifiedTime; changed.push(local); continue;
      }
      if(local){ remote.id = local.id; remote.src = local.src; }
      S.notes[remote.id] = remote; changed.push(remote);
    }
    // supprimées dans le Drive
    for(const n of Object.values(S.notes)) if(n.driveId && !ids.has(n.driveId) && !n.dirty){ delete S.notes[n.id]; dbDel(n.id); changed.push(null); }
    const keep = changed.filter(Boolean);
    if(keep.length) await dbPutMany(keep.map(n=>{ const c={...n}; delete c._new; return c; }));
    // 2. envoyer ce qui a changé ici (par paquets)
    const out = Object.values(S.notes).filter(n => n.dirty && !n._new);
    for(let i=0; i<out.length; i+=25){
      const part = out.slice(i, i+25);
      if(out.length>25) status(`Envoi vers le Drive… ${i}/${out.length}`, "off");
      const r = await call("push", {items: part.map(n => n.deleted ? {trash:true, id:n.driveId} : toItem(n))});
      for(let j=0; j<part.length; j++){ const n = part[j], x = (r.results||[])[j]; if(!x || !x.ok) continue;
        if(n.deleted){ delete S.notes[n.id]; await dbDel(n.id); }
        else { n.driveId = x.id; n.driveMod = x.modifiedTime; n.dirty = false; const c={...n}; delete c._new; await dbPut(c); } }
    }
    await syncArchive(res.archive);
    lastSync = Date.now(); syncErr = ""; syncErrMsg = "";
    if(changed.length && S.main.kind==="welcome"){ newNote(); renderSide(); if(innerWidth<=520) setPane("list"); }
    else if(changed.length){ renderSide(); if(!(S.main.kind==="note"&&dirty)) { const cur=S.notes[S.main.id]; if(S.main.kind!=="note" || (cur && !cur._new && document.activeElement?.id!=="text")) renderMain(); } }
  }catch(e){ syncErr = e.message==="key" ? "key" : "net"; syncErrMsg = e.message; }
  syncing = false; setStatus();
}
function scheduleSync(){ clearTimeout(syncT); syncT = setTimeout(sync, 3000); setStatus(); }
function syncSoon(ms){ clearTimeout(syncT); syncT = setTimeout(sync, ms); }
setInterval(() => sync(), 60000);
addEventListener("online", () => { setStatus(); syncSoon(500); });
addEventListener("offline", () => setStatus());

/* ===== Ligne d'état ===== */
function status(txt, cls){ $("#dot").className = "dot " + (cls||""); $("#status").textContent = txt; const w=$("#wStatus"); if(w) w.textContent = "État : " + txt + (syncErrMsg?" · "+syncErrMsg:""); }
function setStatus(){
  const pending = Object.values(S.notes).filter(n => n.dirty && !n._new).length, b = $("#syncBtn");
  b.hidden = true;
  if(!linked()){ status("Sur cet appareil", "local"); b.hidden=false; b.textContent="Relier au Drive"; b.onclick=()=>{
    const v = (prompt("Colle ici le lien ou la clé « Mes notes » envoyés par Claude") || "").trim(); const m = v.match(/cle=([\w-]+)/) || v.match(/^([\w-]{20,})$/);
    if(m){ try{ localStorage.setItem("mn.key", m[1]); }catch(_){} setStatus(); syncSoon(100); } else if(v) toast("Clé non reconnue"); }; return; }
  if(!navigator.onLine){ status("Hors ligne" + (pending?` · ${pending} à envoyer`:"") , "off"); return; }
  if(syncing){ status("Synchronisation…", "off"); return; }
  if(syncErr==="key"){ status("Clé du Drive refusée", "off"); return; }
  if(syncErr==="net"){ status("Drive injoignable" + (pending?` · ${pending} à envoyer`:""), "off"); b.hidden=false; b.textContent="Réessayer"; b.onclick=()=>sync(); return; }
  status(pending ? `${pending} à envoyer` : "À jour", pending ? "off" : "");
}

function toast(t, action, fn, ms){ const el=$("#toast"); el.textContent=t;
  if(action){ const b=document.createElement("button"); b.className="tbtn"; b.textContent=action; b.onclick=e=>{ e.stopPropagation(); el.classList.remove("show","act"); fn(); }; el.append(" ", b); el.classList.add("act"); } else el.classList.remove("act");
  el.classList.add("show"); clearTimeout(toast._t); toast._t=setTimeout(()=>el.classList.remove("show","act"), ms||2000); }

/* ===== Démarrage ===== */
(async () => {
  try{ (await dbAll()).forEach(n => S.notes[n.id] = n); }catch(e){ toast("Stockage indisponible sur cet appareil"); }
  S.archCount = ((await kvGet("archive").catch(()=>null)) || []).length;
  newNote(); setStatus();
  if(!plainNotes().length && !live().some(n=>n.kind!=="note")){
    S.main = {kind:"welcome"};
    $("#bar").innerHTML = `${backBtn}<span class="when"></span>`;
    $("#page").innerHTML = `<h2>Bienvenue</h2><div class="hint">Ton carnet est vide sur cet appareil.<br><br>
      ${linked() ? `Tes notes arrivent du Drive…<br><br>` : `Touche « Relier au Drive » en bas et colle la clé envoyée par Claude pour retrouver tes notes.<br><br>`}
      Ou <button class="pill" data-act="import">Importer le fichier de notes</button> préparé par Claude.<br><br>
      <button class="pill" id="wNew">Commencer une note</button><br><br><span id="wStatus"></span></div>`;
    $("#wNew").onclick=()=>newNote(); setStatus();
  }
  try{ navigator.storage?.persist?.(); }catch(_){}            // demander au navigateur de ne jamais effacer les notes
  if(linked() && navigator.onLine) syncSoon(300);
  addEventListener("visibilitychange", () => { if(document.visibilityState==="visible") syncSoon(300); });
  if("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(()=>{});
})();
})();
