// Arranque: inicio de sesión con Firebase y conexión de la app con la base de datos.
import {
  initializeApp, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserPopupRedirectResolver,
  GoogleAuthProvider, signInWithPopup, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendPasswordResetEmail, updateProfile, onAuthStateChanged, signOut,
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache,
  collection, doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, onSnapshot, terminate, clearIndexedDbPersistence,
  getAI, getGenerativeModel, GoogleAIBackend, initializeAppCheck, ReCaptchaEnterpriseProvider, ReCaptchaV3Provider
} from './fb.js';

const firebaseConfig = {
  apiKey: 'AIzaSyAAS4gwB0uta66twAuYSkatrbtgVyiw2Bk',
  authDomain: 'gastos-3efef.firebaseapp.com',
  projectId: 'gastos-3efef',
  storageBucket: 'gastos-3efef.firebasestorage.app',
  messagingSenderId: '236628247743',
  appId: '1:236628247743:web:c7cd0f4bdf599d19b9f20a'
};

const app = initializeApp(firebaseConfig);
const auth = initializeAuth(app, {
  persistence: [indexedDBLocalPersistence, browserLocalPersistence],
  popupRedirectResolver: browserPopupRedirectResolver
});
let fs;
try {
  fs = initializeFirestore(app, { ignoreUndefinedProperties: true, localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (e) {
  fs = initializeFirestore(app, { ignoreUndefinedProperties: true, localCache: memoryLocalCache() });
}

const $ = s => document.querySelector(s);

/* ---------- IA (Gemini) para categorizar gastos ---------- */
// App Check: prueba que los pedidos a Gemini vienen de esta app. Va la clave del sitio de reCAPTCHA (v3 o Enterprise).
const APPCHECK = { tipo: 'enterprise', clave: '6LcAY0UuAAAAAHNgBuwEQ1nPLOMFqowgNiQOZUkk' };
if (APPCHECK.clave) {
  try {
    const provider = APPCHECK.tipo === 'enterprise' ? new ReCaptchaEnterpriseProvider(APPCHECK.clave) : new ReCaptchaV3Provider(APPCHECK.clave);
    initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
  } catch (e) {}
}
// Para tareas simples (categorizar) alcanza el modelo liviano; para leer un Excel de cualquier formato se usa uno más potente ({ fuerte: true }).
// Si un modelo no existe o no está disponible, se pasa al siguiente de la lista.
const MODELOS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'];
const MODELOS_FUERTES = ['gemini-3.8-flash', 'gemini-3.5-flash', ...MODELOS];
const NO_HAY = /not.?found|404|not supported|unsupported/i, SIGUE = /permission|403|billing|quota|429|exhausted|overloaded|503|unavailable/i;
let ai = null, mi = 0, mf = 0;
const SAMPLE = {
  json: async (prompt, opts) => {
    const fuerte = !!(opts && opts.fuerte), lista = fuerte ? MODELOS_FUERTES : MODELOS;
    const pedir = async () => {
      ai = ai || getAI(app, { backend: new GoogleAIBackend() });
      for (let k = fuerte ? mf : mi; k < lista.length; k++) {
        try {
          const model = getGenerativeModel(ai, { model: lista[k], generationConfig: { responseMimeType: 'application/json', temperature: 0 } });
          const r = await model.generateContent(prompt + ' Respondé solo con JSON.');
          return JSON.parse(r.response.text());
        } catch (e) {
          const m = String(e && e.message);
          if (NO_HAY.test(m)) { if (fuerte) mf = k + 1; else mi = k + 1; continue; }
          if (fuerte && SIGUE.test(m) && k < lista.length - 1) continue;
          throw e;
        }
      }
      throw new Error('sin modelo');
    };
    const sig = opts && opts.signal;
    if (!sig) return pedir();
    return Promise.race([pedir(), new Promise((_, no) => { if (sig.aborted) no(new Error('abort')); sig.addEventListener('abort', () => no(new Error('abort'))); })]);
  }
};

/* ---------- la base de datos, con la misma forma que usa la app ---------- */
// Sin conexión, una escritura queda guardada en el teléfono y se sube sola después: no se espera a que llegue.
const enCola = p => { p.catch(() => {}); return Promise.race([p, new Promise(r => setTimeout(r, 2500))]); };
const snapDoc = d => ({ id: d.id, exists: d.exists(), data: () => d.data(), metadata: d.metadata });
const snapCol = s => ({ docs: s.docs.map(snapDoc), size: s.size, empty: s.empty, metadata: s.metadata, docChanges: () => s.docChanges() });
function docRef(path) {
  const r = doc(fs, path);
  return {
    id: r.id, path,
    get: async () => snapDoc(await getDoc(r)),
    set: d => enCola(setDoc(r, d)),
    update: d => enCola(updateDoc(r, d)),
    delete: () => enCola(deleteDoc(r)),
    onSnapshot: (next, err) => onSnapshot(r, s => next(snapDoc(s)), err),
    collection: p => colRef(path + '/' + p)
  };
}
function colRef(path) {
  const c = collection(fs, path);
  return {
    path,
    doc: id => docRef(path + '/' + (id || doc(c).id)),
    get: async () => snapCol(await getDocs(c)),
    onSnapshot: (next, err) => onSnapshot(c, s => next(snapCol(s)), err)
  };
}
const DB = { doc: docRef, collection: colRef };

/* ---------- cerrar sesión: borra lo guardado en este teléfono ---------- */
function borrarLocal() {
  try {
    const ks = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf('gastos.') === 0) ks.push(k); }
    ks.forEach(k => localStorage.removeItem(k));
  } catch (e) {}
}
window.__salir = async () => {
  try { await signOut(auth); } catch (e) {}
  try { await terminate(fs); await clearIndexedDbPersistence(fs); } catch (e) {}
  borrarLocal();
  location.reload();
};

/* ---------- pantalla de entrada ---------- */
let modo = 'entrar';   // 'entrar' o 'crear'
const ERR = {
  'auth/invalid-credential': 'El email o la contraseña no son correctos.',
  'auth/wrong-password': 'El email o la contraseña no son correctos.',
  'auth/user-not-found': 'No hay una cuenta con ese email.',
  'auth/invalid-email': 'Ese email no es válido.',
  'auth/missing-password': 'Escribí la contraseña.',
  'auth/email-already-in-use': 'Ya hay una cuenta con ese email: entrá con tu contraseña.',
  'auth/weak-password': 'La contraseña tiene que tener al menos 6 caracteres.',
  'auth/too-many-requests': 'Demasiados intentos. Esperá un rato y probá de nuevo.',
  'auth/network-request-failed': 'No hay conexión. Revisá internet y probá de nuevo.',
  'auth/popup-blocked': 'El navegador bloqueó la ventana de Google. Probá de nuevo o entrá con tu email.',
  'auth/operation-not-supported-in-this-environment': 'Desde acá no se puede entrar con Google. Abrí la app en Safari o entrá con tu email.',
  'auth/unauthorized-domain': 'Falta autorizar esta dirección en Firebase (Dominios autorizados).',
  'auth/account-exists-with-different-credential': 'Ese email ya entra de otra forma: probá con tu email y contraseña.'
};
const msg = e => ERR[e && e.code] || 'No se pudo entrar. Probá de nuevo.';
function pintarModo() {
  const crear = modo === 'crear';
  $('#lgNom').hidden = !crear;
  $('#lgOk').textContent = crear ? 'Crear cuenta' : 'Entrar';
  $('#lgModo').textContent = crear ? 'Ya tengo cuenta: entrar' : 'No tengo cuenta: crear una';
  $('#lgPass').autocomplete = crear ? 'new-password' : 'current-password';
  $('#lgOlvido').hidden = crear;
  $('#lgErr').textContent = ''; $('#lgErr').classList.remove('lg-ok');
}
function ocupado(b) { ['#lgOk', '#lgGoogle'].forEach(s => { $(s).disabled = b; }); }
$('#lgModo').addEventListener('click', () => { modo = modo === 'crear' ? 'entrar' : 'crear'; pintarModo(); });
$('#lgGoogle').addEventListener('click', async () => {
  $('#lgErr').textContent = '';
  ocupado(true);
  try { await signInWithPopup(auth, new GoogleAuthProvider()); }
  catch (e) { if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') $('#lgErr').textContent = msg(e); }
  ocupado(false);
});
$('#lgForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const err = $('#lgErr'); err.textContent = ''; err.classList.remove('lg-ok');
  const mail = $('#lgMail').value.trim(), pass = $('#lgPass').value;
  if (!mail) { err.textContent = 'Escribí tu email.'; $('#lgMail').focus(); return; }
  if (!pass) { err.textContent = 'Escribí la contraseña.'; $('#lgPass').focus(); return; }
  ocupado(true);
  try {
    if (modo === 'crear') {
      const nom = $('#lgNom').value.trim().replace(/\s+/g, ' ');
      if (!nom) { err.textContent = 'Escribí tu nombre.'; ocupado(false); $('#lgNom').focus(); return; }
      const cr = await createUserWithEmailAndPassword(auth, mail, pass);
      try { await updateProfile(cr.user, { displayName: nom }); } catch (e) {}
      try { localStorage.setItem('gastos.yo.v1', nom.slice(0, 16)); } catch (e) {}
    } else {
      await signInWithEmailAndPassword(auth, mail, pass);
    }
  } catch (e) { err.textContent = msg(e); }
  ocupado(false);
});
$('#lgOlvido').addEventListener('click', async () => {
  const err = $('#lgErr'), mail = $('#lgMail').value.trim();
  err.classList.remove('lg-ok');
  if (!mail) { err.textContent = 'Escribí tu email arriba y tocá de nuevo.'; $('#lgMail').focus(); return; }
  try { await sendPasswordResetEmail(auth, mail); err.textContent = 'Te mandamos un email para elegir una contraseña nueva.'; err.classList.add('lg-ok'); }
  catch (e) { err.textContent = msg(e); }
});
pintarModo();

/* ---------- con la sesión iniciada, arranca la app ---------- */
let arrancada = false;
function arrancar(user) {
  // si en este teléfono había datos de otra persona, se borran antes de mostrar nada
  try {
    const prev = localStorage.getItem('gastos.uid.v1');
    if (prev && prev !== user.uid) borrarLocal();
    localStorage.setItem('gastos.uid.v1', user.uid);
    const nom = (user.displayName || '').trim().split(/\s+/)[0];
    if (nom && !localStorage.getItem('gastos.yo.v1')) localStorage.setItem('gastos.yo.v1', nom.slice(0, 16));
  } catch (e) {}
  window.__cuenta = user.email || user.displayName || '';
  const USER = { id: async () => user.uid, can: async () => true };
  window.claude = { use: async n => n === 'db' ? DB : n === 'user' ? USER : n === 'sample' ? SAMPLE : null };
  $('#login').hidden = true;
  $('#cargando').hidden = true;
  const s = document.createElement('script');
  s.textContent = $('#appsrc').textContent;
  document.body.appendChild(s);
  arrancada = true;
  const pk = leerImport();
  if (pk) importar(user, pk);
}
/* ---------- importar datos de la versión anterior (link con #importar=...) ---------- */
function leerImport() {
  const h = location.hash;
  if (h.indexOf('#importar=') !== 0) return null;
  try {
    const b = h.slice(10).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b + '==='.slice((b.length + 3) % 4));
    const o = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
    return o && Array.isArray(o.docs) ? o : null;
  } catch (e) { return null; }
}
function quitarHash() { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} }
function ventana(html) {
  let w = $('#impW');
  if (!w) { w = document.createElement('div'); w.id = 'impW'; document.body.appendChild(w); }
  w.innerHTML = '<div class="imp-c">' + html + '</div>';
  return w;
}
const escH = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function importar(user, pk) {
  const base = 'data/users/' + user.uid;
  const movs = pk.docs.filter(d => d.data && d.data.monto != null);
  const ctas = ((pk.docs.find(d => d.id === 'cfg-cuentas') || {}).data || {}).cuentas || [];
  const w = ventana('<b>Importar tus datos</b><p>Se van a sumar a esta cuenta <b>' + movs.length + ' movimientos</b>' +
    (ctas.length ? ' y las cuentas <b>' + ctas.map(c => escH(c.n)).join(', ') + '</b>' : '') + '.</p>' +
    '<button class="save" id="impOk">Importar</button><button class="link" id="impNo">Cancelar</button><p class="err" id="impErr"></p>');
  $('#impNo').onclick = () => { w.remove(); quitarHash(); };
  $('#impOk').onclick = async () => {
    $('#impOk').disabled = true; $('#impOk').textContent = 'Importando…';
    try {
      // cuentas: se suman a las que ya existan; si un lugar está ocupado, va al siguiente libre
      const prev = await getDoc(doc(fs, base + '/cfg-cuentas'));
      const ya = prev.exists() && Array.isArray(prev.data().cuentas) ? prev.data().cuentas : [];
      const libres = ['p', 'q', 'r'].filter(x => !ya.some(c => c.id === x));
      const mapa = {}, nuevas = [];
      for (const c of ctas) {
        const igual = ya.find(x => String(x.n).toLowerCase() === String(c.n).toLowerCase() && !x.sid);
        if (igual) { mapa[c.id] = igual.id; continue; }
        const id = libres.includes(c.id) ? c.id : libres[0];
        if (!id) continue;
        libres.splice(libres.indexOf(id), 1);
        mapa[c.id] = id; nuevas.push(Object.assign({}, c, { id }));
      }
      if (nuevas.length) await setDoc(doc(fs, base + '/cfg-cuentas'), { tipo: 'cfg', cuentas: ya.concat(nuevas) });
      // categorías: se juntan con las que ya haya
      for (const d of pk.docs) {
        const m = d.id.match(/^(cfg-fijos|cfg-ingresos)(?:-([pqr]))?$/);
        if (!m) continue;
        if (m[2] && !mapa[m[2]]) continue;
        const id = m[1] + (m[2] ? '-' + mapa[m[2]] : ''), key = m[1] === 'cfg-fijos' ? 'fijos' : 'cats';
        const ex = await getDoc(doc(fs, base + '/' + id));
        const lista = (ex.exists() && Array.isArray(ex.data()[key]) ? ex.data()[key] : []).slice();
        for (const f of (d.data[key] || [])) if (!lista.some(x => x.n === f.n)) lista.push(f);
        await setDoc(doc(fs, base + '/' + id), Object.assign({}, d.data, { [key]: lista }));
      }
      // movimientos (con el mismo id: importar dos veces no duplica)
      for (const d of movs) {
        const o = Object.assign({}, d.data);
        if (o.cta) { if (!mapa[o.cta]) continue; o.cta = mapa[o.cta]; }
        await setDoc(doc(fs, base + '/' + d.id), o);
      }
      ventana('<b>Listo</b><p>Se importaron tus datos.</p><button class="save" id="impFin">Ver la app</button>');
      $('#impFin').onclick = () => { $('#impW').remove(); quitarHash(); };
    } catch (e) {
      $('#impOk').disabled = false; $('#impOk').textContent = 'Importar';
      $('#impErr').textContent = 'No se pudo importar. Revisá la conexión y probá de nuevo.';
    }
  };
}

onAuthStateChanged(auth, user => {
  if (user) { if (!arrancada) arrancar(user); }
  else if (arrancada) location.reload();
  else { $('#cargando').hidden = true; $('#login').hidden = false; }
});
