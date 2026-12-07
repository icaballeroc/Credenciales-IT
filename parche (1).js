'use strict';

const GUARD_URL = 'https://icaballeroc.github.io/payment-recepcion-app/';
const guardLink = id => `${GUARD_URL}?id=${encodeURIComponent(id)}`;

const SKIP_RESP = ['','free','site','n/a','na'];

function genCredId(){
  const year = new Date().getFullYear();
  for(let i = 0; i < 20; i++){
    const n = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    const id = `RET-${year}-${n}`;
    if(!credCache.some(x => x.id === id)) return id;
  }
  return crypto.randomUUID();
}

async function sbWrite(url, opts){
  const res = await retryFetch(url, opts);
  if(!res.ok){
    const e = new Error(`HTTP ${res.status} — ${(await res.text()).slice(0,200)}`);
    e.server = true; throw e;
  }
  return res;
}

function fromRow(r){
  const e = String(r.estado||'').toLowerCase().replace(/\s/g,'');
  return { ...r, estado: (e==='auth' || e==='autorizado') ? 'AUTORIZADO' : 'NO AUTORIZADO' };
}

function parseVenc(v){
  if(!v) return null;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(v).trim());
  if(m) return new Date(+m[3], +m[2]-1, +m[1], 23, 59, 59);
  const d = new Date(v); return isNaN(d) ? null : d;
}
function daysUntil(v){ const d = parseVenc(v); return d ? Math.ceil((d - Date.now())/86400000) : Infinity; }
function fmtDate(v){ const d = parseVenc(v); return d ? d.toLocaleDateString('es-PY',{day:'2-digit',month:'2-digit',year:'numeric'}) : '—'; }

async function updateCredField(c, patch, successMsg){
  const updated = { ...c, ...patch };
  const idx = credCache.findIndex(x => x.id === c.id);
  if(idx < 0) return;
  const url = `${SUPABASE_URL}/rest/v1/credenciales`;
  const opts = { method:'POST', headers:{...SB, Prefer:'resolution=merge-duplicates,return=minimal'}, body: JSON.stringify([toRow(updated)]) };
  try{
    if(!navigator.onLine) throw new Error('offline');
    await sbWrite(url, opts);
    credCache[idx] = updated; renderCredList();
    if(successMsg) toast(successMsg, 'success');
  }catch(e){
    if(e.server){ toast('El servidor rechazó el cambio: ' + e.message, 'error', 10000); return; }
    credCache[idx] = updated; renderCredList(); queueOp({ url, opts });
    toast('Sin conexión — el cambio se aplicará al reconectar', 'warning');
  }
}

async function deleteCred(c){
  const url = `${SUPABASE_URL}/rest/v1/credenciales?id=eq.${encodeURIComponent(c.id)}`;
  const opts = { method:'DELETE', headers: SB };
  const remove = () => { credCache = credCache.filter(x => x.id !== c.id); selectedIds.delete(c.id); renderCredList(); };
  try{
    if(!navigator.onLine) throw new Error('offline');
    await sbWrite(url, opts); remove(); toast('Credencial eliminada', 'success');
  }catch(e){
    if(e.server){ toast('No se pudo eliminar: ' + e.message, 'error', 10000); return; }
    remove(); queueOp({ url, opts }); toast('Sin conexión — se eliminará al reconectar', 'warning');
  }
}

function openNewCredForm(){
  let draft = {};
  try{ draft = JSON.parse(localStorage.getItem(AUTOSAVE_KEY)) || {}; }catch{}
  const fld = (id, label) => `<div class="field" id="nc-f-${id}"><label>${label}</label><input id="nc-${id}" maxlength="80" autocomplete="off" value="${esc(draft[id]||'')}"><div class="err-msg">Campo requerido</div></div>`;
  openModal(`
    <div class="modal-head"><h3>Nueva credencial</h3></div>
    <div class="modal-body">
      <div class="photo-drop" id="nc-photo-drop" tabindex="0" role="button" aria-label="Subir foto"><span>📷<br>Foto</span></div>
      <input type="file" id="nc-photo-input" accept="image/*" class="hidden">
      ${fld('responsable','Responsable *')}${fld('cedula','Cédula *')}${fld('equipo','Equipo *')}
      ${fld('marca','Marca')}${fld('modelo','Modelo')}${fld('serie','Serie')}${fld('inventario','N° Inventario')}
      <div class="field"><label>Motivo</label><textarea id="nc-motivo" maxlength="200" rows="2">${esc(draft.motivo||'')}</textarea><div class="char-count"><span id="nc-motivo-count">0</span>/200</div></div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" id="nc-cancel">Cancelar</button>
      <button class="btn btn-primary" id="nc-submit">Crear credencial</button>
    </div>`, root => {
    let photoData = draft.foto || null;
    const fields = ['responsable','cedula','equipo','marca','modelo','serie','inventario','motivo'];
    const q = id => root.querySelector('#nc-' + id);

    const saveDraft = () => { const d = {}; fields.forEach(f => d[f] = q(f).value); d.foto = photoData; try{ localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(d)); }catch{} };
    fields.forEach(f => q(f).addEventListener('input', debounce(saveDraft, 400)));
    q('motivo').addEventListener('input', e => { root.querySelector('#nc-motivo-count').textContent = e.target.value.length; });
    root.querySelector('#nc-motivo-count').textContent = q('motivo').value.length;
    ['responsable','cedula','equipo'].forEach(f => q(f).addEventListener('blur', () => {
      const ok = q(f).value.trim() !== '', w = root.querySelector('#nc-f-' + f);
      w.classList.toggle('invalid', !ok); w.classList.toggle('valid', ok);
    }));

    const drop = root.querySelector('#nc-photo-drop'), file = root.querySelector('#nc-photo-input');
    const showPhoto = () => { drop.innerHTML = `<img src="${photoData}" alt="Vista previa">`; };
    drop.addEventListener('click', () => file.click());
    drop.addEventListener('keydown', e => { if(e.key === 'Enter') file.click(); });
    file.addEventListener('change', async () => {
      const f = file.files[0]; if(!f) return;
      drop.textContent = 'Comprimiendo...';
      try{ photoData = await compressImage(f); showPhoto(); saveDraft(); }catch{ toast('No se pudo procesar la foto', 'error'); }
    });
    if(photoData) showPhoto();

    const SKIP = SKIP_RESP;
    const norm = s => String(s||'').toLowerCase().trim();
    const setV = (f, v) => { q(f).value = v || ''; q(f).dispatchEvent(new Event('input', { bubbles:true })); };
    const fill = it => {
      if(!SKIP.includes(norm(it.resp))) setV('responsable', it.resp);
      setV('equipo', it.tipo); setV('modelo', it.modelo);
      setV('marca', String(it.modelo||'').split(' ')[0]);
      setV('serie', it.serie); setV('inventario', it.inv);
      ['responsable','equipo'].forEach(f => { const w = root.querySelector('#nc-f-' + f); w.classList.remove('invalid'); w.classList.add('valid'); });
    };
    const attach = (field, key) => {
      const input = q(field), wrap = input.parentElement;
      wrap.style.position = 'relative';
      const box = document.createElement('div');
      box.style.cssText = 'position:absolute;left:0;right:0;top:100%;z-index:50;background:var(--surface);border:1px solid var(--border);border-radius:8px;box-shadow:var(--shadow-md);max-height:220px;overflow-y:auto;display:none;';
      wrap.appendChild(box);
      const run = debounce(() => {
        const t = norm(input.value);
        if(t.length < 2){ box.style.display = 'none'; return; }
        const msg = m => { box.innerHTML = `<div style="padding:10px;font-size:12px;color:var(--muted);">${m}</div>`; box.style.display = 'block'; };
        if(!invCache.length) return msg('Inventario aún no cargado…');
        const hits = invCache.filter(r => norm(r[key]).includes(t) && (key !== 'resp' || !SKIP.includes(norm(r.resp)))).slice(0, 8);
        if(!hits.length) return msg('Sin coincidencias en el inventario');
        box.innerHTML = hits.map((r,i) => `<div data-i="${i}" style="padding:9px 12px;cursor:pointer;border-bottom:1px solid var(--border);font-size:13px;color:var(--text);"><b>#${esc(r.inv)}</b> · ${esc(r.tipo)} ${esc(r.modelo)}<br><span style="font-size:11px;color:var(--muted);">Serie: ${esc(r.serie||'-')}${r.resp ? ' · ' + esc(r.resp) : ''}</span></div>`).join('');
        box.style.display = 'block';
        box.querySelectorAll('[data-i]').forEach(d => d.addEventListener('mousedown', e => { e.preventDefault(); fill(hits[+d.dataset.i]); box.style.display = 'none'; }));
      }, 150);
      input.addEventListener('input', e => { if(e.isTrusted) run(); });
      input.addEventListener('blur', () => setTimeout(() => { box.style.display = 'none'; }, 150));
    };
    attach('responsable','resp'); attach('serie','serie'); attach('inventario','inv');

    root.querySelector('#nc-cancel').addEventListener('click', closeModal);
    root.querySelector('#nc-submit').addEventListener('click', async () => {
      const vals = {}; fields.forEach(f => vals[f] = q(f).value.trim());
      const missing = ['responsable','cedula','equipo'].filter(f => !vals[f]);
      if(missing.length){
        missing.forEach(f => root.querySelector('#nc-f-' + f).classList.add('invalid'));
        toast('Completá los campos requeridos', 'warning'); return;
      }
      const btn = root.querySelector('#nc-submit');
      btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Creando...';
      const newCred = {
        id: genCredId(), ...vals, foto: photoData, estado: 'AUTORIZADO',
        fecha: new Date().toISOString(), creado_por: currentUser.nombre, historial: [],
        dias_validez: null, vencimiento: null, created_at: new Date().toISOString()
      };
      const url = `${SUPABASE_URL}/rest/v1/credenciales`;
      const opts = { method:'POST', headers:{...SB, Prefer:'return=minimal'}, body: JSON.stringify([toRow(newCred)]) };
      try{
        if(!navigator.onLine) throw new Error('offline');
        await sbWrite(url, opts);
        credCache.unshift(newCred); renderCredList();
        toast('Credencial creada', 'success');
      }catch(e){
        if(e.server){
          console.error(e);
          toast('No se pudo guardar: ' + e.message, 'error', 10000);
          btn.disabled = false; btn.innerHTML = 'Crear credencial';
          return;
        }
        queueOp({ url, opts }); credCache.unshift(newCred); renderCredList();
        toast('Sin conexión — se sincronizará al reconectar', 'warning');
      }
      localStorage.removeItem(AUTOSAVE_KEY);
      closeModal();
    });
  });
}

(function injectCredStyles(){
  if(document.getElementById('cred-print-style')) return;
  const st = document.createElement('style');
  st.id = 'cred-print-style';
  st.textContent = `
    .cred-print{ width:380px; max-width:100%; padding:24px 20px 18px; border:2px solid #ccc; border-radius:16px; box-shadow:none; background:#fff; color:#111; text-align:center; }
    .cred-print .cred-logo{ display:block; width:60px; height:auto; margin:0 auto 14px; }
    .cred-print .cred-title{ font-size:13px; font-weight:800; letter-spacing:.4px; margin:0 0 10px; color:#111; }
    .cred-print .qr-wrap{ display:block; width:300px; max-width:100%; margin:0 auto; }
    .cred-print .qr-wrap #qr-box img, .cred-print .qr-wrap #qr-box canvas{ width:100% !important; height:auto !important; }
    .cred-print .name{ font-size:15px; font-weight:800; margin:12px 0 3px; color:#111; }
    .cred-print .cid{ font-family:'Courier New',monospace; font-size:10px; font-weight:700; letter-spacing:2px; color:#444; word-break:break-all; }
    .cred-print .cid.long{ font-size:8px; letter-spacing:.5px; }
  `;
  document.head.appendChild(st);
})();

function showPrintableCred(c){
  const longId = String(c.id).length > 20;
  openModal(`
    <div class="modal-head"><h3>Credencial imprimible</h3></div>
    <div class="modal-body">
      <div class="cred-print" id="print-target">
        <img class="cred-logo" src="${LOGO_DATA_URI}" alt="PAYMENT">
        <div class="cred-title">CREDENCIAL DE RETIRO</div>
        <div class="qr-wrap"><div id="qr-box"></div></div>
        <div class="name">${esc(c.responsable)}</div>
        <div class="cid${longId ? ' long' : ''}">${esc(c.id)}</div>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-secondary" id="print-close">Cerrar</button>
      <button class="btn btn-secondary" id="print-download">⬇️ Descargar imagen</button>
      <button class="btn btn-primary" id="print-print">🖨️ Imprimir</button>
    </div>`, root => {
    try{
      new QRCode(root.querySelector('#qr-box'), {
        text: guardLink(c.id), width: 600, height: 600,
        colorDark: '#000000', colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.M
      });
    }catch{ root.querySelector('#qr-box').textContent = '[QR no disponible]'; }
    root.querySelector('#print-close').addEventListener('click', closeModal);
    root.querySelector('#print-print').addEventListener('click', () => window.print());
    root.querySelector('#print-download').addEventListener('click', async () => {
      try{
        const canvas = await html2canvas(root.querySelector('#print-target'), { scale: 4, backgroundColor: '#ffffff' });
        const a = document.createElement('a');
        a.download = `credencial_${String(c.id).replace(/[^\w.-]+/g,'_')}.png`;
        a.href = canvas.toDataURL('image/png');
        a.click();
      }catch{ toast('No se pudo generar la imagen', 'error'); }
    });
  });
}

function renderInvStats(){
  const total = invCache.length;
  const asig = invCache.filter(i => i.resp && !SKIP_RESP.includes(String(i.resp).toLowerCase().trim())).length;
  document.getElementById('inv-stats').innerHTML =
    statCard(total,'Total') + statCard(total-asig,'Disponibles','green') + statCard(asig,'Asignados','amber');
}

function handleInvFile(file){
  const reader = new FileReader();
  reader.onload = e => {
    try{
      const wb = XLSX.read(e.target.result, { type:'array' });
      const ws = wb.Sheets['Contact Finance'] || wb.Sheets[wb.SheetNames[0]];
      const raw = XLSX.utils.sheet_to_json(ws, { header:1, defval:'' });
      const map = new Map();
      for(const r of raw.slice(1)){
        const inv = String(r[0]).trim(); if(!inv) continue;
        map.set(inv, { inv, serie:String(r[1]||''), resp:String(r[3]||''), area:String(r[4]||''), tipo:String(r[5]||''), modelo:String(r[6]||''), proc:String(r[7]||''), ram:String(r[8]||''), alm:String(r[9]||'') });
      }
      const rows = [...map.values()];
      if(!rows.length){ toast('No se encontraron filas con # Inv', 'error'); return; }
      showImportPreview(rows);
    }catch{ toast('No se pudo leer el archivo Excel', 'error'); }
  };
  reader.readAsArrayBuffer(file);
}

async function batchUpsertInventory(rows){
  const track = document.getElementById('inv-progress-track'), fill = document.getElementById('inv-progress-fill');
  track.classList.remove('hidden'); fill.style.width = '0%';
  const now = new Date().toISOString();
  const mapped = rows.map(r => ({ ...r, updated_at: now }));
  let ok = 0, fail = 0, lastErr = '';
  for(let i = 0; i < mapped.length; i += 100){
    const batch = mapped.slice(i, i + 100);
    try{
      await sbWrite(`${SUPABASE_URL}/rest/v1/inventario?on_conflict=inv`, {
        method:'POST', headers:{...SB, Prefer:'resolution=merge-duplicates,return=minimal'}, body: JSON.stringify(batch)
      });
      ok += batch.length;
    }catch(e){ fail += batch.length; lastErr = e.message; }
    fill.style.width = Math.min(100, ((i+100)/mapped.length)*100) + '%';
  }
  if(fail) toast(`${ok} importados, ${fail} con error: ${lastErr}`, 'error', 10000);
  else toast(`Importación completada: ${ok} equipos`, 'success');
  setTimeout(() => track.classList.add('hidden'), 800);
  await loadInventory(); renderInventory();
}

(function(){
  const b = document.getElementById('btn-new-cred'), n = b.cloneNode(true);
  b.replaceWith(n); n.addEventListener('click', openNewCredForm);
})();
