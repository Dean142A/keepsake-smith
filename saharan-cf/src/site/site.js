// Progressive enhancement only — the site works without it.
(() => {
  // Mobile nav
  const head = document.querySelector('.masthead');
  const toggle = head?.querySelector('.nav-toggle');
  toggle?.addEventListener('click', () => {
    const open = head.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(open));
  });

  // Comments: fetched at runtime so a new approval shows without a rebuild.
  const box = document.getElementById('comments');
  if (box?.dataset.post) {
    fetch(`/api/comments?post=${encodeURIComponent(box.dataset.post)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(({ comments = [] }) => {
        box.innerHTML = comments.length
          ? comments.map((c) => `<div class="comment">
              <div class="comment-author">${esc(c.author_name)}</div>
              <div class="comment-date">${esc(c.created_at || '').slice(0, 10)}</div>
              <div class="comment-body">${esc(c.content)}</div>
            </div>`).join('')
          : '<p class="comment-note">No comments yet. Be the first.</p>';
      })
      .catch(() => { box.innerHTML = '<p class="comment-note">Comments are unavailable right now.</p>'; });
  }

  // Comment form
  const form = document.getElementById('comment-form');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const res = await fetch('/api/comments', { method: 'POST', body: new FormData(form) });
      const data = await res.json().catch(() => ({}));
      form.innerHTML = `<p class="comment-note">${esc(
        res.ok ? (data.message || 'Thanks — your comment is awaiting review.') : (data.error || 'Something went wrong. Please try again.')
      )}</p>`;
    } catch {
      btn.disabled = false;
    }
  });

  // Search
  const results = document.getElementById('search-results');
  if (results) {
    const input = document.getElementById('q');
    const initial = new URLSearchParams(location.search).get('q');
    if (initial && input) input.value = initial;
    const run = async (q) => {
      if (!q || q.length < 2) { results.innerHTML = ''; return; }
      results.innerHTML = '<p class="comment-note">Searching&hellip;</p>';
      try {
        const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
        const { results: rows = [] } = await r.json();
        results.innerHTML = rows.length
          ? rows.map((x) => `<article class="search-result">
              <h3><a href="/${esc(x.slug)}/">${esc(x.title)}</a></h3>
              <p>${x.snippet || esc(x.excerpt || '')}</p>
            </article>`).join('')
          : `<p class="comment-note">Nothing found for &ldquo;${esc(q)}&rdquo;.</p>`;
      } catch {
        results.innerHTML = '<p class="comment-note">Search is unavailable right now.</p>';
      }
    };
    if (initial) run(initial);
    let t;
    input?.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => run(input.value.trim()), 250); });
    input?.closest('form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = input.value.trim();
      history.replaceState(null, '', q ? `/search/?q=${encodeURIComponent(q)}` : '/search/');
      run(q);
    });
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
})();
