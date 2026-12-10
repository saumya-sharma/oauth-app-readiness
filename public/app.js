// Copy link, checklist ticks, catalogue filter and the live research log.
document.addEventListener('click', e => {
  const b = e.target.closest('[data-copy]');
  if (b) { navigator.clipboard?.writeText(b.dataset.copy); b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy link'), 1500); }
});
const art = document.querySelector('article.guide');
if (art) {
  const k = 'checklist:' + art.dataset.slug;
  const saved = JSON.parse(localStorage.getItem(k) || '[]');
  art.querySelectorAll('.checklist input').forEach(cb => {
    cb.checked = saved.includes(+cb.dataset.i);
    cb.addEventListener('change', () => {
      const on = [...art.querySelectorAll('.checklist input')].filter(x => x.checked).map(x => +x.dataset.i);
      localStorage.setItem(k, JSON.stringify(on));
    });
  });
}
const filter = document.getElementById('filter');
if (filter) {
  const own = document.getElementById('onlyown');
  const apply = () => {
    const q = filter.value.toLowerCase();
    document.querySelectorAll('table.cat tbody tr').forEach(tr => {
      tr.style.display = tr.dataset.name.includes(q) && (!own.checked || tr.dataset.managed === 'false') ? '' : 'none';
    });
  };
  filter.addEventListener('input', apply); own.addEventListener('change', apply);
}
const live = document.getElementById('live');
if (live) {
  const t0 = Date.now();
  const es = new EventSource('/api/generate?q=' + encodeURIComponent(live.dataset.q) + (live.dataset.force === '1' ? '&force=1' : ''));
  const add = (msg, cls) => { const li = document.createElement('li'); li.innerHTML = '<span>' + ((Date.now() - t0) / 1000).toFixed(1) + 's</span> '; li.append(msg); if (cls) li.className = cls; live.append(li); li.scrollIntoView({ block: 'nearest' }); };
  es.onmessage = ev => {
    const d = JSON.parse(ev.data);
    if (d.type === 'step') add(d.msg);
    if (d.type === 'done') { es.close(); add('Done. Opening the guide.', 'ok'); document.getElementById('done').innerHTML = '<a class="button" href="/guides/' + d.slug + '?new=1">Open the guide</a>'; setTimeout(() => (location.href = '/guides/' + d.slug + '?new=1'), 1200); }
    if (d.type === 'error') { es.close(); add('Stopped: ' + d.msg, 'err'); }
  };
  es.onerror = () => { es.close(); add('Connection closed.', 'err'); };
}
