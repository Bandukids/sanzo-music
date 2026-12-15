// Each open editor writes its own copy. Reloads can offer earlier copies without
// one tab replacing another tab's work on the same song.
const fields = ['type','mode','workspace','title','styles','description','lyrics','abcLyrics','abcPrompt','instrumental','abcInstrumental'];
const snapshot = form => Object.fromEntries(fields.map(name => [name, form?.[name]]));
const same = (a,b) => JSON.stringify(snapshot(a)) === JSON.stringify(snapshot(b));

export function initDraftRecovery({panel, documentState, restore, warn}) {
  const pageId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  const owned = new Set();
  const accepted = new Map();
  let candidates = [], storageWarning = false;
  const ownerPrefix = id => 'sanzo:editor:v1:' + encodeURIComponent(id) + ':';

  function capture(form, editingId) {
    const doc = documentState();
    if (!doc?.ownerId || !['songs','abc'].includes(form.type)) return;
    const key = ownerPrefix(doc.ownerId) + [form.workspace, editingId || '', pageId].map(encodeURIComponent).join(':');
    const record = {revision: doc.revision, time: Date.now(), editingId, form: snapshot(form)};
    try {
      if (same(form, doc.form)) localStorage.removeItem(key);
      else { localStorage.setItem(key, JSON.stringify(record)); owned.add(key); }
    } catch {
      if (!storageWarning) warn('浏览器无法暂存草稿。离开前请复制歌词或导出未保存内容。');
      storageWarning = true;
    }
  }

  function refresh() {
    const doc = documentState();
    panel.hidden = true;
    if (!doc?.ownerId) return;
    const prefix = ownerPrefix(doc.ownerId);
    const records = [];
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(prefix)) continue;
        const raw = localStorage.getItem(key);
        let record;
        try { record = JSON.parse(raw); } catch { continue; }
        if (!record?.form || !Number.isFinite(record.time)) continue;
        if (same(record.form, doc.form)) {
          if (doc.revision >= record.revision && localStorage.getItem(key) === raw) localStorage.removeItem(key);
          continue;
        }
        if (!owned.has(key) && accepted.get(key) !== raw) records.push({key, raw, ...record});
      }
    } catch { return; }
    candidates = records.sort((a,b) => b.time - a.time);
    if (!candidates.length) return;
    const record = candidates[0];
    panel.querySelector('[data-draft-summary]').textContent = '本机有未同步的创作草稿（' + candidates.length + '）';
    panel.querySelector('small').textContent = new Date(record.time).toLocaleString() +
      (doc.revision !== record.revision ? ' · 云端版本已更新，恢复前请核对。' : '');
    const form = record.form;
    const lines = form.type === 'abc' ? [form.title,form.abcLyrics,form.abcPrompt] : [form.title,form.description,form.lyrics,form.styles];
    panel.querySelector('pre').textContent = [...new Set(lines.filter(Boolean))].join('\n') || '（空白草稿）';
    panel.hidden = false;
  }

  panel.addEventListener('click', event => {
    const action = event.target.closest('button')?.dataset.draftAction;
    const record = candidates[0], doc = documentState();
    if (!action || !record || !doc?.ownerId || !record.key.startsWith(ownerPrefix(doc.ownerId))) return;
    try {
      if (localStorage.getItem(record.key) === record.raw) {
        if (action === 'restore') {
          accepted.set(record.key, record.raw);
          restore(record.form, record.editingId);
          capture(record.form, record.editingId);
        } else if (action === 'discard') localStorage.removeItem(record.key);
      }
    } catch { warn('浏览器无法读取本机草稿。'); }
    refresh();
  });
  window.addEventListener('storage', event => {
    if (event.key?.startsWith('sanzo:editor:v1:')) refresh();
  });
  window.addEventListener('sanzo-sync', ({detail}) => {
    if (detail.namespace === 'workspace' && detail.status === 'saved') refresh();
  });
  refresh();
  return {capture};
}
