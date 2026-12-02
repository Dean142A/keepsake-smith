// The dashboard. Vanilla JS, no framework, no build step — the whole thing is
// one module so the client's admin loads as fast as the static site does.

const API = '/api/admin';
const $ = (sel, root = document) => root.querySelector(sel);

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { me: null, summary: null, terms: [] };

// ---------------------------------------------------------------- transport
async function api(path, options = {}) {
  const res = await fetch(API + path, {
    credentials: 'same-origin',
    headers: options.body && !(options.body instanceof FormData) ? { 'content-type': 'application/json' } : undefined,
    ...options,
  });
  if (res.status === 401) { showLogin(); throw new Error('Not signed in'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Keep the body on the error. Several refusals are useful rather than
    // final -- "that image is still used by these three posts", "this author
    // has 12 posts, pick someone to inherit them" -- and the caller cannot
    // offer the next step if all it gets is a sentence.
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/**
 * Show a freshly generated password, once.
 *
 * Deliberately not a toast: a toast clears itself after five seconds, and
 * this is the only time this value exists anywhere readable. It stays until
 * dismissed, and says plainly that there is no second chance -- the stored
 * form is a PBKDF2 hash, so nothing can recover it afterwards.
 */
function showPassword(name, login, password) {
  const box = document.createElement('div');
  box.className = 'notice notice-warning';
  box.style.cssText = 'position:relative;padding:14px 16px';
  box.innerHTML = `
    <p style="margin:0 0 6px"><strong>Password for ${esc(name)}</strong>${login ? ` (username <code>${esc(login)}</code>)` : ''}</p>
    <p style="margin:0 0 10px">
      <code class="new-password" style="font-size:18px;letter-spacing:.5px;user-select:all">${esc(password)}</code>
    </p>
    <p class="muted" style="margin:0 0 10px">
      Copy it now and send it to them. It is not stored anywhere readable and
      cannot be shown again — if it is lost, issue another one.
    </p>
    <button class="button button-small" type="button">Copy</button>
    <button class="button button-small" type="button" data-dismiss>Done</button>`;

  const [copy, done] = box.querySelectorAll('button');
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(password); copy.textContent = 'Copied'; }
    catch { copy.textContent = 'Select it and copy'; }
  });
  done.addEventListener('click', () => box.remove());
  $('#toast').prepend(box);
}

function toast(message, kind = 'success') {
  const el = document.createElement('p');
  el.className = `notice notice-${kind}`;
  el.textContent = message;
  $('#toast').append(el);
  setTimeout(() => el.remove(), 5000);
}

/** ISO -> the value a datetime-local input wants, in the reader's own zone. */
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The inverse, for sending back. An empty box means "clear it". */
const fromLocalInput = (value) => (value ? new Date(value).toISOString() : null);

const fmtDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

const fmtDate = (iso) => {
  if (!iso) return '—';
  const d = new Date(String(iso).replace(' ', 'T'));
  return Number.isNaN(+d) ? String(iso).slice(0, 10)
    : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

const badge = (status) => `<span class="badge badge-${esc(status)}">${esc(status)}</span>`;

// ---------------------------------------------------------------- shell
function showLogin(panel = 'login') {
  $('#login').hidden = false;
  $('#adminmenu').hidden = true;
  $('#wpbody').hidden = true;
  document.body.classList.remove('ready');
  // One box at a time: sign in, ask for a link, or set a new password.
  for (const name of ['login', 'forgot', 'reset']) {
    $(`#${name}-form`).hidden = name !== panel;
  }
  $(panel === 'forgot' ? '#forgot-user' : panel === 'reset' ? '#reset-pass' : '#login-user')?.focus();
}

function showApp() {
  $('#login').hidden = true;
  $('#adminmenu').hidden = false;
  $('#wpbody').hidden = false;
  document.body.classList.add('ready');
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#login-error');
  err.hidden = true;
  $('#login-note').hidden = true;
  const button = $('#login-form button[type=submit]');
  button.disabled = true;
  try {
    const { user } = await api('/login', {
      method: 'POST',
      body: JSON.stringify({ login: $('#login-user').value, password: $('#login-pass').value }),
    });
    state.me = user;
    $('#login-pass').value = '';
    showApp();
    await boot();
  } catch (e2) {
    err.textContent = e2.message;
    err.hidden = false;
  } finally {
    button.disabled = false;
  }
});

// ------------------------------------------------------- forgotten password
$('#show-forgot').addEventListener('click', () => {
  // Carry anything already typed across, so asking for a link after a failed
  // sign-in does not mean typing the username again.
  $('#forgot-user').value = $('#login-user').value;
  $('#forgot-done').hidden = true;
  $('#forgot-error').hidden = true;
  showLogin('forgot');
});

$('#show-login').addEventListener('click', () => showLogin('login'));

$('#forgot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#forgot-error');
  const done = $('#forgot-done');
  const button = $('#forgot-form button[type=submit]');
  err.hidden = true;
  done.hidden = true;
  button.disabled = true;
  try {
    const res = await api('/forgot', {
      method: 'POST', body: JSON.stringify({ login: $('#forgot-user').value }),
    });
    // The server will not say whether an account matched, so neither can we.
    done.textContent = res.message;
    done.hidden = false;
  } catch (e2) {
    err.textContent = e2.message;
    err.hidden = false;
  } finally {
    button.disabled = false;
  }
});

/** The token from the emailed link, held in memory only. */
let resetToken = null;

$('#reset-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#reset-error');
  const button = $('#reset-form button[type=submit]');
  err.hidden = true;
  const password = $('#reset-pass').value;
  if (password !== $('#reset-pass2').value) {
    err.textContent = 'Those two do not match.';
    err.hidden = false;
    return;
  }
  button.disabled = true;
  try {
    const res = await api('/reset', {
      method: 'POST', body: JSON.stringify({ token: resetToken, password }),
    });
    resetToken = null;
    // Straight to the sign-in box rather than signing them in: typing the new
    // password once is what proves it is the one they think it is.
    $('#login-user').value = res.login;
    const note = $('#login-note');
    note.textContent = 'Password set. Sign in with it.';
    note.hidden = false;
    $('#login-error').hidden = true;
    showLogin('login');
    $('#login-pass').focus();
  } catch (e2) {
    err.textContent = e2.message;
    err.hidden = false;
  } finally {
    button.disabled = false;
  }
});

/**
 * A reset link was followed.
 *
 * The token rides in the fragment, which never reaches a server. It is taken
 * out of the address bar immediately so it is not left sitting in a shared
 * screen, a screenshot or a copied URL.
 */
async function openResetLink(token) {
  resetToken = token;
  history.replaceState(null, '', location.pathname);
  try {
    const { name } = await api('/reset/check', { method: 'POST', body: JSON.stringify({ token }) });
    $('#reset-who').textContent = `Setting a new password for ${name}.`;
    showLogin('reset');
  } catch (e) {
    resetToken = null;
    const err = $('#login-error');
    err.textContent = e.message;
    err.hidden = false;
    showLogin('login');
  }
}

$('#logout').addEventListener('click', async () => {
  await api('/logout', { method: 'POST' }).catch(() => {});
  location.hash = '';
  showLogin();
});

// ---------------------------------------------------------------- routing
/**
 * Which screens a role may open.
 *
 * The menu reads from this and so does the router, so a hidden screen cannot
 * be reached by typing its hash either. None of it is security -- the API
 * enforces that, and would refuse an author's request regardless -- but a
 * screen that loads and then fills with "Not allowed" is a worse answer than
 * a screen that was never offered.
 */
const SCREEN_NEEDS = {
  dashboard: 'write',
  posts: 'write',
  edit: 'write',
  media: 'upload',
  pages: 'publish',
  comments: 'moderate',
  messages: 'moderate',
  subscribers: 'moderate',
  terms: 'write',
  users: 'publish',
  settings: 'manageSettings',
};

const RANKS = { admin: 3, editor: 2, author: 1, subscriber: 0 };
const NEEDS = { manageUsers: 3, manageSettings: 3, deploy: 2, publish: 2, moderate: 2, write: 1, upload: 1 };
/** Mirrors can() in src/worker/lib/auth.js. */
const can = (action) => (RANKS[state.me?.role] ?? 0) >= (NEEDS[action] ?? 3);
const maySee = (screen) => can(SCREEN_NEEDS[screen] ?? 'manageUsers');

const routes = {
  dashboard: renderDashboard,
  posts: renderPosts,
  pages: (p) => renderPosts(p, 'page'),
  media: renderMedia,
  comments: renderComments,
  messages: renderMessages,
  subscribers: renderSubscribers,
  terms: renderTerms,
  users: renderUsers,
  settings: renderSettings,
  edit: renderEditor,
};

function parseHash() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  return { name: parts[0] || 'dashboard', arg: parts[1], params: new URLSearchParams(query || '') };
}

async function router() {
  const { name, arg, params } = parseHash();
  if (!maySee(name)) {
    // Typed, bookmarked, or followed from an old link. Say so rather than
    // bouncing silently to the dashboard, which looks like a broken link.
    $('#screen').innerHTML = '<div class="notice notice-error"><p>That section is not part of your account.</p></div>';
    return;
  }
  const render = routes[name] || renderDashboard;
  for (const li of document.querySelectorAll('#adminmenu li')) {
    li.classList.toggle('current', li.dataset.route === name);
  }
  $('#screen').innerHTML = '<p><span class="spinner"></span></p>';
  try {
    await render({ arg, params });
  } catch (err) {
    $('#screen').innerHTML = `<div class="notice notice-error"><p>${esc(err.message)}</p></div>`;
  }
}

window.addEventListener('hashchange', router);

// ---------------------------------------------------------------- screens
async function renderDashboard() {
  const s = await api('/summary');
  state.summary = s;
  updateBadge('#pending-count', s.pendingComments);
  updateBadge('#message-count', s.newMessages);

  // An author's dashboard is their own desk. The API already withholds
  // everything else, so this is about what to lay out, not what to conceal.
  if (s.scope === 'own') return renderAuthorDashboard(s);

  // Four things can be unconfigured without anything visibly breaking, so
  // they are said out loud here rather than left to be discovered.
  const warnings = [
    s.deployHook === 'off' ? 'The deploy hook is not set, so Publish saves your changes but the public site will not update until someone rebuilds it. Ask your developer to run <code>scripts/set-deploy-hook.sh</code>.' : '',
    s.overdueScheduled ? `<strong>${s.overdueScheduled} scheduled post(s) are past their time and still not live.</strong> Scheduled publishing runs on a timer every 15 minutes; if this does not clear, the timer is not running and your developer should check the Worker's cron trigger.` : '',
    s.mail === 'off' ? 'Contact-form messages are not being emailed to you. They are still saved and listed under Messages, so nothing is lost \u2014 this only affects whether you get a notification.' : '',
    s.turnstile === 'off' ? 'Spam protection (Turnstile) is not switched on. The comment, contact and newsletter forms still work and nothing is published without your approval, but expect more junk in the review queues.' : '',
  ].filter(Boolean);

  $('#screen').innerHTML = `
    <div class="page-head"><h1>Dashboard</h1></div>
    ${warnings.map((w) => `<div class="notice notice-warning"><p>${w}</p></div>`).join('')}
    <div class="dashboard-cards">
      ${card('Posts', s.posts, `${s.published} published · ${s.drafts} drafts`, '#/posts')}
      ${card('Comments awaiting review', s.pendingComments, s.pendingComments ? 'Needs your attention' : 'All clear', '#/comments')}
      ${card('Unread messages', s.newMessages, s.newMessages ? 'From the Contact page' : 'Nothing waiting', '#/messages')}
      ${card('Media items', s.media, 'In the library', '#/media')}
      ${card('Newsletter sign-ups', s.subscribers ?? 0, 'From the footer form', '#/subscribers')}
      ${card('Users', s.users, 'With an account', '#/users')}
    </div>
    <div class="postbox" style="margin-top:20px">
      <div class="postbox-header"><h2>Publishing</h2></div>
      <div class="inside">
        <p class="muted">Publishing a post rebuilds the site; the new version is live about half a minute later.</p>
        <p>${liveState(s)}</p>
      </div>
    </div>`;
}

/** Their posts, their drafts, comments waiting on their stories. */
function renderAuthorDashboard(s) {
  const name = (state.me?.display_name || '').split(' ')[0];
  $('#screen').innerHTML = `
    <div class="page-head"><h1>${name ? `Hello, ${esc(name)}` : 'Dashboard'}</h1></div>
    <p class="muted" style="margin-top:-8px">Your work on Saharan Styles.</p>
    <div class="dashboard-cards">
      ${card('Your posts', s.posts, `${s.published} published · ${s.drafts} ${s.drafts === 1 ? 'draft' : 'drafts'}`, '#/posts')}
      ${card('Comments on your stories', s.pendingComments, s.pendingComments ? 'Waiting for an editor to review' : 'Nothing waiting', '#/posts')}
      ${card('Your uploads', s.media, 'Images you added', '#/media')}
    </div>
    <div class="postbox" style="margin-top:20px">
      <div class="postbox-header"><h2>Publishing</h2></div>
      <div class="inside">
        <p class="muted">Saving a post as <strong>Pending</strong> puts it in front of an editor.
        Once it is published it reaches readers about half a minute later \u2014 there is nothing else to press.</p>
      </div>
    </div>`;
}

/**
 * What readers are being served, against what the database holds. Worth its
 * own line: a deploy hook pointed at a build project that is not connected
 * answers 200 and changes nothing, so "Rebuilding..." on its own proves
 * nothing. If this line stops moving, the build is not running.
 */
function liveState(s) {
  if (!s.lastBuiltAt) return 'The live site has no build stamp yet — it predates this check.';
  const when = new Date(s.lastBuiltAt);
  const mins = Math.max(0, Math.round((Date.now() - when.getTime()) / 60000));
  const ago = mins < 60 ? `${mins} minute${mins === 1 ? '' : 's'} ago`
    : mins < 2880 ? `${Math.round(mins / 60)} hour${Math.round(mins / 60) === 1 ? '' : 's'} ago`
    : `${Math.round(mins / 1440)} days ago`;
  if (s.liveIsCurrent) return `<strong>Up to date.</strong> The live site was built ${esc(ago)} and matches your latest change.`;
  const n = s.queuedRebuilds;
  return `<strong>The live site is behind.</strong> It was last built ${esc(ago)}, before your most recent change`
    + `${n ? ` — ${n} ${n === 1 ? 'page is' : 'pages are'} waiting` : ''}.`;
}

const card = (label, value, sub, href) => `
  <div class="postbox"><div class="inside">
    <h2><a href="${href}">${esc(label)}</a></h2>
    <div class="stat">${esc(value)}</div>
    <p class="muted">${esc(sub)}</p>
  </div></div>`;


async function renderPosts({ params }, type = 'post') {
  const status = params.get('status') || 'all';
  const page = Number(params.get('page')) || 1;
  const q = params.get('q') || '';
  const data = await api(`/posts?type=${type}&status=${status}&page=${page}&q=${encodeURIComponent(q)}`);
  const label = type === 'page' ? 'Pages' : 'Posts';
  const route = type === 'page' ? 'pages' : 'posts';

  $('#screen').innerHTML = `
    <div class="page-head">
      <h1>${label}</h1>
      <button class="button button-small" id="add-new">Add New</button>
    </div>
    <ul class="subsubsub">
      ${['all', 'publish', 'scheduled', 'draft', 'pending', 'trash']
        // Trash only appears once there is something in it, as in WordPress.
        // Trash and Scheduled appear only when they hold something, as in WordPress.
        .filter((s) => !['trash', 'scheduled'].includes(s) || (data.counts?.[s] ?? 0) > 0 || status === s)
        .map((s) => {
          const n = s === 'all'
            ? Object.entries(data.counts || {}).filter(([k]) => k !== 'trash').reduce((a, [, v]) => a + v, 0)
            : s === 'scheduled' ? (data.counts?.scheduled ?? 0)
            : (data.counts?.[s] ?? 0);
          const href = `#/${type === 'page' ? 'pages' : 'posts'}?status=${s}`;
          return `<li><a href="${href}" class="${s === status ? 'current' : ''}">${s === 'all' ? 'All' : esc(s)} <span class="muted">(${n})</span></a></li>`;
        }).join('')}
    </ul>
    <div class="tablenav">
      <div>
        <select id="bulk-action">
          <option value="">Bulk actions</option>
          ${status === 'trash'
            ? '<option value="restore">Restore</option><option value="purge">Delete permanently</option>'
            : '<option value="trash">Move to Trash</option>'}
        </select>
        <button class="button button-small" id="bulk-apply">Apply</button>
      </div>
      <form id="post-search">
        <input type="search" name="q" value="${esc(q)}" placeholder="Search ${label.toLowerCase()}" aria-label="Search ${label.toLowerCase()}">
        <button class="button button-small" type="submit">Search</button>
        ${q ? `<a class="button button-small" href="#/${route}?status=${status}">Clear</a>` : ''}
      </form>
    </div>
    <table class="wp-list-table">
      <thead><tr>
        <th style="width:28px"><input type="checkbox" id="check-all" aria-label="Select all"></th>
        <th class="column-title">Title</th><th>Author</th><th>Categories</th><th>Comments</th><th>Date</th>
      </tr></thead>
      <tbody>
        ${data.posts.length ? data.posts.map(postRow).join('')
          : `<tr><td colspan="6">${q ? `Nothing matches &ldquo;${esc(q)}&rdquo;.` : 'Nothing here yet.'}</td></tr>`}
      </tbody>
    </table>
    ${pager(data, type === 'page' ? 'pages' : 'posts', status)}`;

  $('#add-new').addEventListener('click', async () => {
    const res = await api('/posts', { method: 'POST', body: JSON.stringify({ title: 'Untitled', type }) });
    location.hash = `#/edit/${res.id}`;
  });

  const noun = type === 'page' ? 'page' : 'post';

  $('#post-search').addEventListener('submit', (e) => {
    e.preventDefault();
    const term = new FormData(e.currentTarget).get('q').toString().trim();
    location.hash = `#/${route}?status=${status}${term ? `&q=${encodeURIComponent(term)}` : ''}`;
  });

  const checks = () => [...document.querySelectorAll('.post-check')];
  $('#check-all').addEventListener('change', (e) => {
    for (const c of checks()) c.checked = e.currentTarget.checked;
  });

  $('#bulk-apply').addEventListener('click', async () => {
    const action = $('#bulk-action').value;
    const ids = checks().filter((c) => c.checked).map((c) => c.value);
    if (!action) { toast('Choose an action first.', 'error'); return; }
    if (!ids.length) { toast('Nothing is selected.', 'error'); return; }
    if (action === 'purge' && !confirm(`Permanently delete ${ids.length} ${noun}(s)? This also deletes their comments and cannot be undone.`)) return;

    // One request per item rather than a bulk endpoint: each of these already
    // handles its own rebuild and permission checks, and a page holds 25.
    let done = 0;
    const failures = [];
    for (const postId of ids) {
      try {
        if (action === 'trash') await api(`/posts/${postId}`, { method: 'DELETE' });
        else if (action === 'restore') await api(`/posts/${postId}/restore`, { method: 'POST' });
        else await api(`/posts/${postId}?permanent=1`, { method: 'DELETE' });
        done++;
      } catch (err) { failures.push(err.message); }
    }
    toast(failures.length ? `${done} done, ${failures.length} failed: ${failures[0]}` : `${done} ${noun}(s) updated.`,
      failures.length ? 'error' : 'success');
    router();
    refreshSummary();
  });

  for (const button of document.querySelectorAll('[data-post-action]')) {
    button.addEventListener('click', async () => {
      const { postAction, postId, postTitle } = button.dataset;
      try {
        if (postAction === 'trash') {
          await api(`/posts/${postId}`, { method: 'DELETE' });
          toast(`Moved to the trash. It is off the public site; the Trash tab can put it back.`);
        } else if (postAction === 'restore') {
          await api(`/posts/${postId}/restore`, { method: 'POST' });
          toast('Restored as a draft.');
        } else {
          // The only irreversible one, so it says exactly what goes.
          if (!confirm(`Permanently delete the ${noun} "${postTitle}"?\n\nThis also deletes its comments, and cannot be undone.`)) return;
          const res = await api(`/posts/${postId}?permanent=1`, { method: 'DELETE' });
          toast(res.deleted?.comments
            ? `Deleted, along with ${res.deleted.comments} comment(s).`
            : 'Deleted.');
        }
        router();
        refreshSummary();
      } catch (err) { toast(err.message, 'error'); }
    });
  }
}

const postRow = (p) => `
  <tr>
    <td><input type="checkbox" class="post-check" value="${p.id}" aria-label="Select ${esc(p.title)}"></td>
    <td class="column-title">
      ${p.status === 'trash'
        ? `<span class="row-title">${esc(p.title)}</span>`
        : `<a class="row-title" href="#/edit/${p.id}">${esc(p.title)}</a>`}
      ${p.publish_at ? ` <span class="post-state">— scheduled for ${esc(fmtDateTime(p.publish_at))}</span>`
        : p.status !== 'publish' ? ` <span class="post-state">— ${esc(p.status)}</span>` : ''}
      <div class="row-actions">
        ${p.status === 'trash' ? `
          <span><button class="button-link" data-post-action="restore" data-post-id="${p.id}">Restore</button></span>
          <span class="delete"><button class="button-link" data-post-action="purge" data-post-id="${p.id}" data-post-title="${esc(p.title)}">Delete permanently</button></span>
        ` : `
          <span><a href="#/edit/${p.id}">Edit</a></span>
          <span><a href="/${esc(p.slug)}/" target="_blank" rel="noopener">View</a></span>
          <span class="delete"><button class="button-link" data-post-action="trash" data-post-id="${p.id}" data-post-title="${esc(p.title)}">Trash</button></span>
        `}
      </div>
    </td>
    <td>${esc(p.author_name || '—')}</td>
    <td>${esc(p.categories || '—')}</td>
    <td>${p.pending_comments ? `<strong>${p.pending_comments}</strong> pending` : '—'}</td>
    <td>${badge(p.status)}<br><span class="muted">${fmtDate(p.published_at || p.updated_at)}</span></td>
  </tr>`;

const pager = (data, route, status) => data.pages > 1 ? `
  <div class="tablenav">
    <span class="muted">Page ${data.page} of ${data.pages}</span>
    <span>
      ${data.page > 1 ? `<a class="button button-small" href="#/${route}?status=${status}&page=${data.page - 1}">&laquo; Previous</a>` : ''}
      ${data.page < data.pages ? `<a class="button button-small" href="#/${route}?status=${status}&page=${data.page + 1}">Next &raquo;</a>` : ''}
    </span>
  </div>` : '';

// ---------------------------------------------------------------- editor
async function renderEditor({ arg }) {
  const id = Number(arg);
  const [{ post, terms, featured }, allTerms, people] = await Promise.all([
    api(`/posts/${id}`), loadTerms(),
    // Only editors can reassign a byline, and /users refuses anyone else.
    can('publish') ? api('/users').catch(() => ({ users: [] })) : Promise.resolve({ users: [] }),
  ]);
  const authors = people.users || [];
  const selected = new Set(terms.map((t) => t.id));

  $('#screen').innerHTML = `
    <div class="page-head">
      <h1>Edit ${post.type === 'page' ? 'Page' : 'Post'}</h1>
      ${post.status === 'publish' && !post.publish_at
        ? `<a class="button button-small" href="/${esc(post.slug)}/" target="_blank" rel="noopener">View</a>`
        : `<a class="button button-small" href="/preview/${post.id}" target="_blank" rel="noopener">Preview</a>`}
    </div>
    <form class="edit-layout" id="editor">
      <div>
        <input id="post-title" type="text" value="${esc(post.title)}" placeholder="Add title" aria-label="Title">
        <p class="muted">Permalink: <code>/${esc(post.slug)}/</code>
          <button type="button" class="button-link" id="edit-slug">Edit</button></p>
        <div class="editor-modes">
          <button type="button" class="editor-mode" data-mode="visual">Visual</button>
          <button type="button" class="editor-mode" data-mode="text">Text</button>
        </div>
        <div class="editor-toolbar">
          ${[['h2', 'Heading'], ['h3', 'Subheading'], ['p', 'Paragraph'], ['strong', 'Bold'],
             ['em', 'Italic'], ['a', 'Link'], ['ul', 'List'], ['blockquote', 'Quote']].map(([t, label]) =>
            `<button type="button" class="button button-small" data-tag="${t}" title="${label}">${label}</button>`).join('')}
          <button type="button" class="button button-small" id="insert-media">Add Media</button>
        </div>
        <div id="post-visual" class="visual-editor" contenteditable="true" spellcheck="true"
             role="textbox" aria-multiline="true" aria-label="Content"></div>
        <textarea id="post-content" spellcheck="true" aria-label="Content, as HTML" hidden>${esc(post.content_html)}</textarea>
        <div class="postbox" style="margin-top:16px">
          <div class="postbox-header"><h2>Excerpt</h2></div>
          <div class="inside"><textarea id="post-excerpt" rows="3" style="width:100%">${esc(post.excerpt || '')}</textarea></div>
        </div>
        <div class="postbox">
          <div class="postbox-header"><h2>Search engines</h2></div>
          <div class="inside">
            <label for="seo-title">SEO title</label>
            <input id="seo-title" type="text" style="width:100%" value="${esc(post.seo_title || '')}" placeholder="${esc(post.title)}">
            <label for="seo-desc" style="margin-top:8px">Meta description</label>
            <textarea id="seo-desc" rows="2" style="width:100%" placeholder="Falls back to the excerpt">${esc(post.seo_description || '')}</textarea>
          </div>
        </div>
      </div>

      <aside>
        <div class="postbox">
          <div class="postbox-header"><h2>Publish</h2></div>
          <div class="inside submitbox">
            <div class="row"><span>Status</span>
              <select id="post-status">
                ${(can('publish') ? ['draft', 'pending', 'publish', 'private'] : ['draft', 'pending'])
                  .map((s) => `<option value="${s}"${post.status === s ? ' selected' : ''}>${s}</option>`).join('')}
              </select>
            </div>
            ${can('publish') ? `<div class="row"><span>Author</span>
              <select id="post-author">
                <option value="">&mdash; none &mdash;</option>
                ${(authors || []).map((a) =>
                  `<option value="${a.id}"${post.author_id === a.id ? ' selected' : ''}>${esc(a.display_name)}</option>`).join('')}
              </select>
            </div>` : ''}
            <div class="row"><span>Published</span>
              <input type="datetime-local" id="post-date" value="${esc(toLocalInput(post.published_at))}">
            </div>
            <div class="row"><span>Publish&nbsp;at</span>
              <input type="datetime-local" id="post-schedule" value="${esc(toLocalInput(post.publish_at))}">
            </div>
            <p class="muted" id="schedule-note" style="margin:-4px 0 0">${post.publish_at
              ? `Scheduled. It goes live within about 15 minutes of ${esc(fmtDateTime(post.publish_at))}.`
              : 'Leave blank to publish immediately. A future time here schedules it.'}</p>
            <div class="row"><span>Comments</span>
              <label style="font-weight:400"><input type="checkbox" id="comments-open" ${post.comments_open ? 'checked' : ''}> Allow</label>
            </div>
            <div class="row">
              <button type="button" class="button" id="save-draft">Save</button>
              <button type="submit" class="button button-primary" id="publish">${post.status === 'publish' ? 'Update' : 'Publish'}</button>
            </div>
            <p class="muted" id="save-state"></p>
          </div>
        </div>

        <div class="postbox">
          <div class="postbox-header"><h2>Revisions</h2></div>
          <div class="inside" id="revisions"><p class="muted">Loading&hellip;</p></div>
        </div>

        <div class="postbox">
          <div class="postbox-header"><h2>Featured image</h2></div>
          <div class="inside">
            <div class="featured-preview" id="featured-preview"></div>
            <button type="button" class="button button-small" id="pick-featured" style="margin-top:8px">Set featured image</button>
            <button type="button" class="button button-small" id="clear-featured" style="margin-top:8px">Remove</button>
          </div>
        </div>

        <div class="postbox">
          <div class="postbox-header"><h2>Categories</h2></div>
          <div class="inside"><div class="term-list" id="category-list">
            ${allTerms.filter((t) => t.taxonomy === 'category').map((t) => termCheckbox(t, selected)).join('')}
          </div></div>
        </div>

        <div class="postbox">
          <div class="postbox-header"><h2>Tags</h2></div>
          <div class="inside"><div class="term-list" id="tag-list">
            ${allTerms.filter((t) => t.taxonomy === 'post_tag').map((t) => termCheckbox(t, selected)).join('')}
          </div></div>
        </div>
      </aside>
    </form>`;

  // The post payload carries the featured image, so there is no need to hunt
  // for it in the paginated media list (where it is usually not on page 1).
  let featuredId = post.featured_media_id;
  let featuredKey = featured?.r2_key || null;
  const drawFeatured = () => {
    const box = $('#featured-preview');
    box.innerHTML = featuredId && featuredKey
      ? `<img src="/media/${esc(featuredKey)}" alt="">`
      : '<p class="muted">None set.</p>';
  };
  drawFeatured();

  $('#pick-featured').addEventListener('click', async () => {
    const picked = await pickMedia();
    if (picked) { featuredId = picked.id; featuredKey = picked.r2_key; drawFeatured(); }
  });
  $('#clear-featured').addEventListener('click', () => { featuredId = null; featuredKey = null; drawFeatured(); });

  $('#edit-slug').addEventListener('click', () => {
    const next = prompt('Permalink slug', post.slug);
    if (next) { post.slug = next; $('#editor').dataset.slug = next; toast('Slug will change when you save.'); }
  });

  // Fills the visual surface, wires paste and the Visual/Text tabs, and
  // restores whichever mode this person last used.
  wireVisualEditor(post.content_html);
  loadRevisions(id);

  for (const button of document.querySelectorAll('[data-tag]')) {
    button.addEventListener('click', () => applyFormat(button.dataset.tag));
  }
  $('#insert-media').addEventListener('click', async () => {
    const picked = await pickMedia();
    if (!picked) return;
    insertAtCursor(`\n<figure class="wp-block-image"><img src="/media/${picked.r2_key}" alt="${esc(picked.alt || '')}"${picked.width ? ` width="${picked.width}" height="${picked.height}"` : ''} loading="lazy"></figure>\n`);
  });

  const collect = (status) => ({
    title: $('#post-title').value,
    slug: $('#editor').dataset.slug || post.slug,
    content_html: editorHtml(),
    excerpt: $('#post-excerpt').value,
    seo_title: $('#seo-title').value || null,
    seo_description: $('#seo-desc').value || null,
    comments_open: $('#comments-open').checked,
    // Absent for an author: the field is not rendered, and sending undefined
    // leaves the byline alone rather than clearing it.
    ...($('#post-author') ? { author_id: $('#post-author').value ? Number($('#post-author').value) : null } : {}),
    published_at: fromLocalInput($('#post-date').value),
    publish_at: fromLocalInput($('#post-schedule').value),
    featured_media_id: featuredId,
    status,
    term_ids: [...document.querySelectorAll('.term-list input:checked')].map((i) => Number(i.value)),
  });

  const save = async (status) => {
    $('#save-state').textContent = 'Saving…';
    try {
      const res = await api(`/posts/${id}`, { method: 'PUT', body: JSON.stringify(collect(status)) });
      $('#save-state').textContent = `Saved ${new Date().toLocaleTimeString()}`;
      if (res.scheduled) toast(`Saved and scheduled. It goes live within about 15 minutes of ${fmtDateTime(res.publish_at)}.`);
      else if (res.deploy?.ok) toast('Saved. The site is rebuilding; it goes live in a minute or two.');
      else if (res.deploy && res.deploy.reason !== 'not-requested') toast(`Saved, but no build started: ${res.deploy.reason}`, 'warning');
      else toast('Saved.');
    } catch (err) {
      $('#save-state').textContent = '';
      toast(err.message, 'error');
    }
  };

  $('#save-draft').addEventListener('click', () => save($('#post-status').value));
  $('#editor').addEventListener('submit', (e) => { e.preventDefault(); save('publish'); $('#post-status').value = 'publish'; });
}

const termCheckbox = (t, selected) =>
  `<label><input type="checkbox" value="${t.id}"${selected.has(t.id) ? ' checked' : ''}> ${esc(t.name)} <span class="muted">(${t.count})</span></label>`;

async function loadTerms() {
  if (!state.terms.length) state.terms = (await api('/terms')).terms;
  return state.terms;
}

// ------------------------------------------------------- editor: HTML hygiene
//
// Two jobs, and they are deliberately NOT the same function.
//
// Paste is untrusted. Word and Google Docs emit nested spans, mso- styles and
// inline junk, and a copied web page can carry event handlers or a
// javascript: href. That goes through a strict allow-list.
//
// Existing content is not untrusted -- it is this publication's own work,
// already on the public site. Running it through the same allow-list would
// be destructive: the 57 posts here use <h1>, <h5>, <h6>, class attributes on
// nearly everything, ol[start], a[target] and a[data-id]. An allow-list
// written from imagination rather than from the corpus would have quietly
// deleted all of it the first time someone opened a post and pressed Update.
// So saving preserves every tag and attribute, and only cleans up what
// contenteditable itself leaves behind.

const PASTE_ALLOWED = {
  p: [], br: [], h1: [], h2: [], h3: [], h4: [], h5: [], h6: [],
  strong: [], em: [], u: [], s: [], sub: [], sup: [],
  a: ['href', 'title', 'target', 'rel'],
  ul: [], ol: ['start'], li: [], blockquote: [], hr: [], code: [], pre: [],
  figure: ['class'], figcaption: [],
  img: ['src', 'alt', 'width', 'height', 'loading'],
  table: [], thead: [], tbody: [], tr: [], th: [], td: [],
};
const RENAME = { b: 'strong', i: 'em', strike: 's', del: 's' };

function sanitizeNode(node, out) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) { out.append(child.textContent); continue; }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    const raw = child.tagName.toLowerCase();
    // Google Docs wraps an entire pasted document in
    // <b style="font-weight:normal">, which is not bold and never was.
    // Renaming it to <strong> would embolden the lot.
    if ((raw === 'b' || raw === 'strong')
        && /font-weight:\s*normal/i.test(child.getAttribute('style') || '')) {
      sanitizeNode(child, out);
      continue;
    }
    const tag = RENAME[raw] || raw;

    if (!Object.hasOwn(PASTE_ALLOWED, tag)) {
      // An unknown wrapper (span, font, section, div from a page layout):
      // drop the tag, keep the words. script and style have no words worth
      // keeping.
      if (raw !== 'script' && raw !== 'style') sanitizeNode(child, out);
      continue;
    }

    const el = document.createElement(tag);
    for (const name of PASTE_ALLOWED[tag]) {
      const value = child.getAttribute?.(name);
      if (value == null) continue;
      if (name === 'href' || name === 'src') {
        // javascript: and data: URLs are the whole reason this exists.
        if (!/^(https?:|mailto:|tel:|\/|#)/i.test(value.trim())) continue;
      }
      el.setAttribute(name, value);
    }
    sanitizeNode(child, el);
    out.append(el);
  }
  return out;
}

/** Strict allow-list. Paste only. */
function sanitizeHtml(html) {
  // A detached document, so nothing in the markup loads or runs while parsing.
  const doc = new DOMParser().parseFromString(`<body>${html}`, 'text/html');
  return sanitizeNode(doc.body, document.createElement('div')).innerHTML;
}

/**
 * Normalise what contenteditable leaves behind, without dropping anything.
 *
 * execCommand is asked for tags rather than CSS (styleWithCSS false), so the
 * residue is <b>, <i> and the occasional <div> used as a paragraph, plus
 * <p><br></p> wherever somebody pressed Enter and changed their mind.
 */
function tidyHtml(html) {
  const root = document.createElement('div');
  root.innerHTML = html;

  for (const [from, to] of Object.entries(RENAME)) {
    for (const el of [...root.querySelectorAll(from)]) {
      const replacement = document.createElement(to);
      replacement.append(...el.childNodes);
      for (const a of el.attributes) replacement.setAttribute(a.name, a.value);
      el.replaceWith(replacement);
    }
  }

  // A bare <div> straight inside the editor is a paragraph the browser named
  // badly. A <div class="..."> from the original content is not, so it stays.
  for (const el of [...root.children]) {
    if (el.tagName === 'DIV' && !el.attributes.length) {
      const para = document.createElement('p');
      para.append(...el.childNodes);
      el.replaceWith(para);
    }
  }

  // Empty paragraphs are deliberately left alone. They look like residue, but
  // .article-body gives every <p> a margin, so an empty one is vertical space
  // on the published page -- and the imported posts are full of them. Tested:
  // stripping them changed the rendered spacing of 29 of 50 articles, which
  // is an edit nobody asked for, arriving the moment someone opened a post
  // and pressed Update. Pressing Enter twice in the classic WordPress editor
  // leaves one too, so keeping them is also the more familiar behaviour.

  return [...root.childNodes]
    .map((n) => (n.nodeType === Node.ELEMENT_NODE ? n.outerHTML : n.textContent.trim()))
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

/**
 * Some bodies have no business in a contenteditable.
 *
 * Two of the pages here carry <style> blocks and an <svg>; one carries a
 * <select>. A <style> inside the editor is live CSS applied to the admin
 * itself, which would restyle the dashboard around it. Those open in Text.
 */
function contentNeedsTextMode(html) {
  return /<(style|script|iframe|select|form)[\s>]/i.test(html || '');
}

// ------------------------------------------------------------ editor: modes
const editorMode = {
  get() { return localStorage.getItem('saharan-editor-mode') === 'text' ? 'text' : 'visual'; },
  set(m) { localStorage.setItem('saharan-editor-mode', m); },
};

/** Whichever surface is in front is the one holding the truth. */
function editorHtml() {
  const visual = $('#post-visual');
  if (visual && !visual.hidden) return tidyHtml(visual.innerHTML);
  return $('#post-content').value;
}

function setEditorMode(mode) {
  const visual = $('#post-visual');
  const text = $('#post-content');
  if (!visual || !text) return;

  if (mode === 'text' && !visual.hidden) text.value = tidyHtml(visual.innerHTML);
  if (mode === 'visual' && visual.hidden) visual.innerHTML = text.value;

  visual.hidden = mode !== 'visual';
  text.hidden = mode === 'visual';
  for (const b of document.querySelectorAll('.editor-mode')) {
    b.classList.toggle('is-active', b.dataset.mode === mode);
  }
  editorMode.set(mode);
  (mode === 'visual' ? visual : text).focus();
}

/** Toolbar. Same eight buttons, routed to whichever surface is in front. */
function applyFormat(tag) {
  const visual = $('#post-visual');
  if (visual && !visual.hidden) {
    visual.focus();
    // execCommand is deprecated and has no replacement with anything like
    // this coverage; every current browser still implements it, and the
    // alternative is hand-rolling selection surgery for eight commands.
    if (tag === 'strong') return document.execCommand('bold');
    if (tag === 'em') return document.execCommand('italic');
    if (tag === 'ul') return document.execCommand('insertUnorderedList');
    if (tag === 'a') {
      const url = prompt('Link to:', 'https://');
      if (url) document.execCommand('createLink', false, url);
      return;
    }
    return document.execCommand('formatBlock', false, tag);
  }
  wrapSelection(tag);
}

/**
 * The last twenty saves, newest first.
 *
 * Restoring brings back the words, not the status: pulling up a draft from
 * last week should not unpublish what is live while you look at it.
 */
async function loadRevisions(postId) {
  const box = $('#revisions');
  if (!box) return;
  try {
    const { revisions, limit } = await api(`/posts/${postId}/revisions`);
    if (!revisions.length) {
      box.innerHTML = '<p class="muted">No earlier versions yet. One is kept each time you save.</p>';
      return;
    }
    box.innerHTML = `
      <ul style="list-style:none;margin:0;padding:0;font-size:13px">
        ${revisions.map((r) => `
          <li style="padding:5px 0;border-bottom:1px solid #f0f0f1">
            <div>${esc(fmtDateTime(r.created_at))}</div>
            <div class="muted">${esc(r.saved_by_name || 'unknown')} &middot; ${Math.round((r.size || 0) / 100) / 10} kB
              &middot; <button class="button-link" data-restore="${r.id}">Restore</button></div>
          </li>`).join('')}
      </ul>
      <p class="muted" style="margin-bottom:0">The last ${limit} are kept.</p>`;

    for (const b of box.querySelectorAll('[data-restore]')) {
      b.addEventListener('click', async () => {
        if (!confirm('Restore this version?\n\nThe current text is saved as a revision first, so this can be undone.')) return;
        try {
          await api(`/posts/${postId}/revisions/${b.dataset.restore}`, { method: 'POST' });
          toast('Restored.');
          router();
        } catch (err) { toast(err.message, 'error'); }
      });
    }
  } catch (err) {
    box.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
  }
}

function wrapSelection(tag) {
  const ta = $('#post-content');
  const { selectionStart: a, selectionEnd: b, value } = ta;
  const inner = value.slice(a, b) || '';
  const open = tag === 'a' ? '<a href="https://">' : `<${tag}>`;
  const text = tag === 'ul' ? `<ul>\n  <li>${inner}</li>\n</ul>` : `${open}${inner}</${tag}>`;
  ta.setRangeText(text, a, b, 'end');
  ta.focus();
}

function insertAtCursor(html) {
  const visual = $('#post-visual');
  if (visual && !visual.hidden) {
    visual.focus();
    document.execCommand('insertHTML', false, html);
    return;
  }
  const ta = $('#post-content');
  ta.setRangeText(html, ta.selectionStart, ta.selectionEnd, 'end');
  ta.focus();
}

function wireVisualEditor(initialHtml) {
  const visual = $('#post-visual');
  const text = $('#post-content');
  if (!visual) return;

  // The site's own HTML, as-is. Sanitising here would delete the <h1>s,
  // classes and ol[start] the existing posts are built from.
  visual.innerHTML = initialHtml || '';

  // Ask for <p> rather than <div>, and for tags rather than inline CSS, so
  // the residue to clean up afterwards is small and predictable.
  try {
    document.execCommand('defaultParagraphSeparator', false, 'p');
    document.execCommand('styleWithCSS', false, false);
  } catch { /* neither is fatal */ }

  visual.addEventListener('paste', (e) => {
    e.preventDefault();
    const html = e.clipboardData.getData('text/html');
    const plain = e.clipboardData.getData('text/plain');
    if (html) {
      document.execCommand('insertHTML', false, sanitizeHtml(html));
    } else {
      // Blank lines become paragraphs; single newlines stay inside one.
      const paras = plain.split(/\n{2,}/).map((p) =>
        `<p>${p.split('\n').map((l) => l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))).join('<br>')}</p>`);
      document.execCommand('insertHTML', false, paras.join(''));
    }
  });

  // Keep the hidden textarea current so an autosave or a stray read of
  // #post-content never sees a stale body.
  visual.addEventListener('input', () => { text.value = tidyHtml(visual.innerHTML); });

  for (const b of document.querySelectorAll('.editor-mode')) {
    b.addEventListener('click', () => setEditorMode(b.dataset.mode));
  }

  if (contentNeedsTextMode(initialHtml)) {
    const visualTab = document.querySelector('.editor-mode[data-mode="visual"]');
    if (visualTab) { visualTab.disabled = true; visualTab.title = 'Not available for this page'; }
    setEditorMode('text');
    const note = document.createElement('p');
    note.className = 'muted';
    note.style.marginTop = '6px';
    note.textContent = 'This page contains a style block or a form, so it opens in Text. '
      + 'A visual editor would run that styling against the dashboard itself.';
    text.after(note);
    return;
  }

  setEditorMode(editorMode.get());
}

// ---------------------------------------------------------------- media
async function renderMedia() {
  const data = await api('/media');
  // The library is shared, but the controls are not: the API refuses a
  // rename or delete on someone else's upload, so the tile should not
  // offer one and collect a 403 on blur.
  const mine = (m) => data.mayEditAll || m.uploaded_by === data.me;
  $('#screen').innerHTML = `
    <div class="page-head"><h1>Media Library</h1></div>
    ${data.mayEditAll ? '' : '<p class="muted" style="margin-top:-8px">The whole library, so you can illustrate your own stories. You can edit and delete the files you added yourself.</p>'}
    <div class="dropzone" id="dropzone">
      <p>Drop files here, or <label class="button" style="display:inline-block">Select files<input type="file" id="file-input" multiple hidden accept="image/jpeg,image/png,image/gif,image/webp,image/avif,application/pdf"></label></p>
      <p class="muted">JPEG, PNG, GIF, WebP, AVIF or PDF, up to 25 MB. SVG uploads are not accepted.</p>
    </div>
    <div class="media-grid" id="media-grid">${data.media.map((m) => mediaTile(m, mine(m))).join('')}</div>`;
  wireUploads(() => router());

  // Alt text saves on blur, like the byline field on Users. A separate Save
  // button per tile would be 400 buttons on this page.
  for (const input of document.querySelectorAll('[data-media-alt]')) {
    const save = async () => {
      if (input.value === input.defaultValue) return;
      try {
        await api(`/media/${input.dataset.mediaAlt}`, {
          method: 'PUT', body: JSON.stringify({ alt: input.value, title: input.value }),
        });
        input.defaultValue = input.value;
        toast('Alt text saved.');
      } catch (err) { toast(err.message, 'error'); input.value = input.defaultValue; }
    };
    input.addEventListener('blur', save);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  }

  for (const button of document.querySelectorAll('[data-media-delete]')) {
    button.addEventListener('click', async () => {
      const { mediaDelete: id, mediaName: name } = button.dataset;
      if (!confirm(`Delete "${name}"? The file is removed from storage and cannot be recovered.`)) return;
      try {
        await api(`/media/${id}`, { method: 'DELETE' });
        toast('Deleted.');
        router();
      } catch (err) {
        // 409 means something still points at it. Name what, rather than
        // just refusing -- "in use" with no detail is a dead end.
        const used = err.data?.inUse ? err.data : null;
        if (!used) { toast(err.message, 'error'); return; }
        const where = [
          ...used.posts.map((p) => `• ${p.title} (${p.status})`),
          ...used.users.map((u) => `• ${u.name}'s portrait`),
        ].join('\n');
        if (!confirm(`"${name}" is still used by:\n\n${where}\n\nDelete it anyway? Those will show a broken image.`)) return;
        try {
          await api(`/media/${id}?force=1`, { method: 'DELETE' });
          toast('Deleted. Rebuilding the affected pages.');
          router();
        } catch (e2) { toast(e2.message, 'error'); }
      }
    });
  }
}

const mediaTile = (m, mayEdit = true) => `
  <figure class="media-item" data-id="${m.id}" data-key="${esc(m.r2_key)}" data-w="${m.width || ''}" data-h="${m.height || ''}" data-alt="${esc(m.alt || '')}">
    <div class="media-thumb">${/^image\//.test(m.mime_type)
      ? `<img src="/media/${esc(m.r2_key)}" alt="${esc(m.alt || '')}" loading="lazy">`
      : `<div style="display:grid;place-items:center;height:100%">${esc(m.mime_type)}</div>`}</div>
    <figcaption class="media-name">${esc(m.filename)}</figcaption>
    <input class="media-alt" ${mayEdit ? `data-media-alt="${m.id}"` : 'disabled'} type="text" value="${esc(m.alt || '')}"
           placeholder="Alt text" aria-label="Alt text for ${esc(m.filename)}">
    ${mayEdit ? `<div class="row-actions" style="text-align:center">
      <span class="delete"><button class="button-link" data-media-delete="${m.id}" data-media-name="${esc(m.filename)}">Delete</button></span>
    </div>` : '<div class="row-actions muted" style="text-align:center">Added by someone else</div>'}
  </figure>`;

function wireUploads(onDone) {
  const zone = $('#dropzone');
  const input = $('#file-input');
  if (!zone) return;

  const upload = async (files) => {
    for (const file of files) {
      const body = new FormData();
      body.append('file', file);
      try {
        await api('/media', { method: 'POST', body });
        toast(`Uploaded ${file.name}`);
      } catch (err) {
        toast(`${file.name}: ${err.message}`, 'error');
      }
    }
    onDone();
  };

  input?.addEventListener('change', () => upload([...input.files]));
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('is-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('is-over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('is-over');
    upload([...e.dataTransfer.files]);
  });
}

/** Modal media picker used by the editor. Resolves to a media row or null. */
function pickMedia() {
  return new Promise(async (resolve) => {
    const { media } = await api('/media');
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:200;display:grid;place-items:center;padding:24px';
    overlay.innerHTML = `
      <div class="postbox" style="max-width:860px;width:100%;max-height:80vh;overflow:auto;margin:0">
        <div class="postbox-header"><h2>Select media</h2><button class="button button-small" id="pm-close">Close</button></div>
        <div class="inside"><div class="media-grid">${media.map(mediaTile).join('')}</div></div>
      </div>`;
    document.body.append(overlay);
    const done = (value) => { overlay.remove(); resolve(value); };
    overlay.addEventListener('click', (e) => { if (e.target === overlay) done(null); });
    $('#pm-close', overlay).addEventListener('click', () => done(null));
    for (const tile of overlay.querySelectorAll('.media-item')) {
      tile.addEventListener('click', () => done({
        id: Number(tile.dataset.id), r2_key: tile.dataset.key,
        width: tile.dataset.w || null, height: tile.dataset.h || null, alt: tile.dataset.alt,
      }));
    }
  });
}

// ---------------------------------------------------------------- comments
async function renderComments({ params }) {
  const status = params.get('status') || 'pending';
  const { comments } = await api(`/comments?status=${status}`);
  $('#screen').innerHTML = `
    <div class="page-head"><h1>Comments</h1></div>
    <ul class="subsubsub">
      ${['pending', 'approved', 'spam', 'trash'].map((s) =>
        `<li><a href="#/comments?status=${s}" class="${s === status ? 'current' : ''}">${s}</a></li>`).join('')}
    </ul>
    <table class="wp-list-table">
      <thead><tr><th>Author</th><th class="column-title">Comment</th><th>In response to</th><th>Date</th></tr></thead>
      <tbody>${comments.length ? comments.map(commentRow).join('')
        : '<tr><td colspan="4">No comments with this status.</td></tr>'}</tbody>
    </table>`;

  for (const button of document.querySelectorAll('[data-comment-action]')) {
    button.addEventListener('click', async () => {
      const { commentId, commentAction } = button.dataset;
      try {
        if (commentAction === 'delete') {
          if (!confirm('Delete this comment permanently? This cannot be undone.')) return;
          await api(`/comments/${commentId}`, { method: 'DELETE' });
        } else {
          await api(`/comments/${commentId}`, { method: 'PUT', body: JSON.stringify({ status: commentAction }) });
        }
        toast('Comment updated.');
        router();
        refreshSummary();
      } catch (err) { toast(err.message, 'error'); }
    });
  }
}

const commentRow = (c) => `
  <tr>
    <td><strong>${esc(c.author_name)}</strong><br><span class="muted">${esc(c.author_email || '')}</span></td>
    <td class="column-title">
      <div class="comment-text">${esc(c.content)}</div>
      <div class="row-actions">
        ${c.status !== 'approved' ? `<span><button class="button-link" data-comment-action="approved" data-comment-id="${c.id}">Approve</button></span>` : ''}
        ${c.status !== 'pending' ? `<span><button class="button-link" data-comment-action="pending" data-comment-id="${c.id}">Unapprove</button></span>` : ''}
        <span><button class="button-link" data-comment-action="spam" data-comment-id="${c.id}">Spam</button></span>
        <span class="delete"><button class="button-link" data-comment-action="delete" data-comment-id="${c.id}">Delete</button></span>
      </div>
    </td>
    <td>${c.post_slug ? `<a href="/${esc(c.post_slug)}/" target="_blank" rel="noopener">${esc(c.post_title || '')}</a>` : '—'}</td>
    <td>${fmtDate(c.created_at)}</td>
  </tr>`;

// ---------------------------------------------------------------- settings
async function renderSettings() {
  const { settings, fields } = await api('/settings');

  $('#screen').innerHTML = `
    <div class="page-head"><h1>Settings</h1></div>
    <p class="muted" style="margin-top:-8px">
      These are rendered into the pages themselves, so saving rebuilds the site.
    </p>
    <div class="postbox"><div class="inside">
      ${fields.map((f) => `
        <div class="field">
          <label for="set-${f.key}">${esc(f.label)}</label>
          ${f.type === 'textarea'
            ? `<textarea id="set-${f.key}" rows="${f.key === 'nav_items' ? 6 : 3}">${esc(settings[f.key] || '')}</textarea>`
            : `<input id="set-${f.key}" type="text" value="${esc(settings[f.key] || '')}">`}
          ${f.hint ? `<p class="muted" style="margin:3px 0 0">${esc(f.hint)}</p>` : ''}
        </div>`).join('')}
      <button class="button button-primary" id="save-settings">Save settings</button>
      <span class="muted" id="settings-state"></span>
    </div></div>`;

  $('#save-settings').addEventListener('click', async () => {
    const payload = Object.fromEntries(fields.map((f) => [f.key, $(`#set-${f.key}`).value]));
    $('#settings-state').textContent = 'Saving\u2026';
    try {
      const res = await api('/settings', { method: 'PUT', body: JSON.stringify(payload) });
      $('#settings-state').textContent = '';
      toast(res.deploy?.ok ? 'Saved. The site is rebuilding.' : 'Saved.');
    } catch (err) {
      $('#settings-state').textContent = '';
      toast(err.message, 'error');
    }
  });
}

// ------------------------------------------------------------ subscribers
async function renderSubscribers() {
  const { subscribers, counts } = await api('/subscribers');
  const active = counts.active || 0;

  $('#screen').innerHTML = `
    <div class="page-head">
      <h1>Newsletter sign-ups</h1>
      ${active ? '<a class="button button-small" href="/api/admin/subscribers.csv">Download CSV</a>' : ''}
    </div>
    <p class="muted" style="margin-top:-8px">
      Collected by the form in the site footer. Nothing is emailed from here yet \u2014
      download the CSV and import it when you pick a newsletter provider.
    </p>
    <table class="wp-list-table">
      <thead><tr>
        <th class="column-title">Email</th>
        <th style="width:150px">Signed up</th>
        <th style="width:120px">Status</th>
      </tr></thead>
      <tbody>${subscribers.length ? subscribers.map(subscriberRow).join('')
        : '<tr><td colspan="3">Nobody has signed up yet.</td></tr>'}</tbody>
    </table>`;

  for (const button of document.querySelectorAll('[data-sub-action]')) {
    button.addEventListener('click', async () => {
      const { subId, subAction } = button.dataset;
      try {
        if (subAction === 'delete') {
          if (!confirm('Remove this address permanently? This cannot be undone.')) return;
          await api(`/subscribers/${subId}`, { method: 'DELETE' });
        } else {
          await api(`/subscribers/${subId}`, { method: 'PUT', body: JSON.stringify({ status: subAction }) });
        }
        toast('Updated.');
        router();
        refreshSummary();
      } catch (err) { toast(err.message, 'error'); }
    });
  }
}

const subscriberRow = (r) => `
  <tr>
    <td class="column-title">
      <strong><a href="mailto:${esc(r.email)}">${esc(r.email)}</a></strong>
      <div class="row-actions">
        ${r.status === 'active'
          ? `<span><button class="button-link" data-sub-action="unsubscribed" data-sub-id="${r.id}">Unsubscribe</button></span>`
          : `<span><button class="button-link" data-sub-action="active" data-sub-id="${r.id}">Resubscribe</button></span>`}
        <span class="delete"><button class="button-link" data-sub-action="delete" data-sub-id="${r.id}">Delete</button></span>
      </div>
    </td>
    <td>${esc(String(r.created_at || '').slice(0, 10))}</td>
    <td>${esc(r.status)}</td>
  </tr>`;

// ---------------------------------------------------------------- messages
async function renderMessages({ params }) {
  const status = params.get('status') || 'new';
  const { messages, counts } = await api(`/messages?status=${status}`);
  const tab = (s) =>
    `<li><a href="#/messages?status=${s}" class="${s === status ? 'current' : ''}">${s} <span class="muted">(${counts[s] || 0})</span></a></li>`;

  $('#screen').innerHTML = `
    <div class="page-head"><h1>Messages</h1></div>
    <p class="muted" style="margin-top:-8px">
      Sent from the Contact page. Every message is stored here whether or not the
      mail provider is configured, so nothing is lost.
    </p>
    <div class="postbox" style="margin:14px 0">
      <div class="inside" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <span>Email forwarding: <strong>${state.summary?.mail === 'on' ? 'on' : 'off'}</strong></span>
        ${state.summary?.mail === 'on'
          ? '<button class="button button-small" id="mail-test">Send test email</button>'
          : '<span class="muted">Messages are still saved here; they are just not emailed to you.</span>'}
        <span class="muted" id="mail-test-result"></span>
      </div>
    </div>
    <ul class="subsubsub">${['new', 'read', 'archived'].map(tab).join('')}</ul>
    <table class="wp-list-table">
      <thead><tr>
        <th style="width:220px">From</th><th class="column-title">Message</th>
        <th style="width:130px">Received</th><th style="width:90px">Emailed</th>
      </tr></thead>
      <tbody>${messages.length ? messages.map(messageRow).join('')
        : `<tr><td colspan="4">No ${esc(status)} messages.</td></tr>`}</tbody>
    </table>`;

  const testButton = $('#mail-test');
  if (testButton) {
    testButton.addEventListener('click', async () => {
      const out = $('#mail-test-result');
      testButton.disabled = true;
      out.textContent = 'Sending\u2026';
      try {
        const res = await api('/mail-test', { method: 'POST' });
        out.textContent = `Sent to ${res.to}. Check that inbox.`;
      } catch (err) {
        // Brevo's own wording, which is the useful part: an unverified
        // sender address fails here and says so.
        out.innerHTML = `<strong style="color:#b32d2e">${esc(err.message)}</strong>`;
      } finally {
        testButton.disabled = false;
      }
    });
  }

  for (const button of document.querySelectorAll('[data-message-action]')) {
    button.addEventListener('click', async () => {
      const { messageId, messageAction } = button.dataset;
      try {
        if (messageAction === 'delete') {
          if (!confirm('Delete this message permanently? This cannot be undone.')) return;
          await api(`/messages/${messageId}`, { method: 'DELETE' });
        } else {
          await api(`/messages/${messageId}`, { method: 'PUT', body: JSON.stringify({ status: messageAction }) });
        }
        toast('Message updated.');
        router();
        refreshSummary();
      } catch (err) { toast(err.message, 'error'); }
    });
  }
}

const messageRow = (m) => `
  <tr>
    <td>
      <strong>${esc(m.name)}</strong><br>
      <a href="mailto:${esc(m.email)}">${esc(m.email)}</a>
    </td>
    <td class="column-title">
      <div class="comment-text">${esc(m.message)}</div>
      <div class="row-actions">
        <span><a href="mailto:${esc(m.email)}?subject=${encodeURIComponent('Re: your message to Saharan Styles')}">Reply</a></span>
        ${m.status !== 'read' ? `<span><button class="button-link" data-message-action="read" data-message-id="${m.id}">Mark read</button></span>` : ''}
        ${m.status !== 'new' ? `<span><button class="button-link" data-message-action="new" data-message-id="${m.id}">Mark unread</button></span>` : ''}
        ${m.status !== 'archived' ? `<span><button class="button-link" data-message-action="archived" data-message-id="${m.id}">Archive</button></span>` : ''}
        <span class="delete"><button class="button-link" data-message-action="delete" data-message-id="${m.id}">Delete</button></span>
      </div>
    </td>
    <td>${fmtDate(m.created_at)}</td>
    <td>${m.emailed ? 'Yes' : '<span class="muted">Stored only</span>'}</td>
  </tr>`;

// ---------------------------------------------------------------- terms
async function renderTerms() {
  state.terms = [];
  const terms = await loadTerms();
  // Authors need to see the categories they are filing under, and what each
  // one already holds. Who gets to invent or retire a section is an editorial
  // decision, so the screen is read-only below `publish` -- matching the API,
  // which refuses the write either way.
  const mayEdit = can('publish');
  const table = (taxonomy, label) => `
    <div class="postbox">
      <div class="postbox-header"><h2>${label}</h2></div>
      <table class="wp-list-table" style="border:0;box-shadow:none">
        <thead><tr><th class="column-title">Name</th><th>Slug</th><th>Count</th></tr></thead>
        <tbody>${terms.filter((t) => t.taxonomy === taxonomy).map((t) => `
          <tr>
            <td class="column-title"><span class="row-title">${esc(t.name)}</span>
              ${mayEdit ? `<div class="row-actions"><span class="delete"><button class="button-link" data-term-delete="${t.id}">Delete</button></span></div>` : ''}
            </td>
            <td>${esc(t.slug)}</td><td>${t.count}</td>
          </tr>`).join('') || '<tr><td colspan="3">None yet.</td></tr>'}
        </tbody>
      </table>
    </div>`;

  $('#screen').innerHTML = `
    <div class="page-head"><h1>Categories &amp; Tags</h1></div>
    ${mayEdit ? '' : '<p class="muted" style="margin-top:-8px">The sections stories are filed under. Adding or removing one is an editor\'s call.</p>'}
    ${mayEdit ? `
    <div class="postbox"><div class="postbox-header"><h2>Add new</h2></div>
      <div class="inside">
        <form id="add-term" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
          <div><label for="term-name">Name</label><input id="term-name" type="text" required></div>
          <div><label for="term-tax">Type</label>
            <select id="term-tax"><option value="category">Category</option><option value="post_tag">Tag</option></select>
          </div>
          <button class="button button-primary" type="submit">Add</button>
        </form>
      </div>
    </div>` : ''}
    ${table('category', 'Categories')}
    ${table('post_tag', 'Tags')}`;

  $('#add-term')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/terms', { method: 'POST', body: JSON.stringify({ name: $('#term-name').value, taxonomy: $('#term-tax').value }) });
      toast('Added.');
      state.terms = [];
      router();
    } catch (err) { toast(err.message, 'error'); }
  });

  for (const button of document.querySelectorAll('[data-term-delete]')) {
    button.addEventListener('click', async () => {
      if (!confirm('Delete this term? Posts keep their content; they just lose this label.')) return;
      try {
        const res = await api(`/terms/${button.dataset.termDelete}`, { method: 'DELETE' });
        toast(res.rehomed
          ? `"${res.name}" deleted. ${res.rehomed} post(s) had no other category and moved to Uncategorized.`
          : `"${res.name}" deleted${res.posts ? ` from ${res.posts} post(s)` : ''}.`);
      } catch (err) { toast(err.message, 'error'); }
      state.terms = [];
      router();
    });
  }
}

// ---------------------------------------------------------------- users
async function renderUsers() {
  const { users } = await api('/users');
  const isAdmin = state.me?.role === 'admin';

  $('#screen').innerHTML = `
    <div class="page-head">
      <h1>Users</h1>
      ${isAdmin ? '<button class="button button-small" id="add-user">Add New</button>' : ''}
    </div>
    <p class="muted" style="margin-top:-8px">
      The portrait and byline appear beside every story this person writes, and on the
      homepage contributor row. Saving one queues a rebuild of their pages.
    </p>
    <p class="muted" style="margin-top:-6px">
      Only <strong>admin</strong>, <strong>editor</strong> and <strong>author</strong> can sign in.
      The WordPress import gave every writer the <strong>subscriber</strong> role, so anyone who
      needs access has to be changed here first.
    </p>
    ${isAdmin ? `
    <div class="postbox" id="new-user" hidden style="margin-bottom:16px">
      <div class="postbox-header"><h2>Add a contributor</h2></div>
      <div class="inside">
        <div class="field"><label for="nu-name">Name</label>
          <input id="nu-name" type="text" placeholder="Ada Okonkwo" maxlength="120"></div>
        <div class="field"><label for="nu-login">Username</label>
          <input id="nu-login" type="text" placeholder="left blank, taken from the name" maxlength="60"></div>
        <div class="field"><label for="nu-email">Email</label>
          <input id="nu-email" type="email" placeholder="optional" maxlength="160"></div>
        <div class="field"><label for="nu-title">Byline</label>
          <input id="nu-title" type="text" placeholder="Contributor, Saharan Styles" maxlength="120"></div>
        <div class="field"><label for="nu-role">Role</label>
          <select id="nu-role">
            <option value="author" selected>author — writes and edits their own posts</option>
            <option value="editor">editor — publishes and moderates everything</option>
            <option value="subscriber">subscriber — a byline only, cannot sign in</option>
            <option value="admin">admin — everything, including users</option>
          </select></div>
        <p><label><input type="checkbox" id="nu-pw"> Give them a password so they can sign in</label></p>
        <p class="muted">Leave that unticked for someone who only needs a byline on their stories.</p>
        <button class="button button-primary" id="nu-save">Add contributor</button>
        <button class="button" id="nu-cancel">Cancel</button>
      </div>
    </div>` : ''}
    <table class="wp-list-table">
      <thead><tr>
        <th style="width:90px">Photo</th><th class="column-title">Name</th>
        <th style="width:260px">Byline</th><th>Role</th><th>Posts</th><th>Can sign in</th>
      </tr></thead>
      <tbody>${users.map(userRow).join('')}</tbody>
    </table>
    <div class="postbox" style="margin-top:18px">
      <div class="postbox-header"><h2>Your password</h2></div>
      <div class="inside">
        <div class="field"><label for="pw-current">Current password</label>
          <input id="pw-current" type="password" autocomplete="current-password"></div>
        <div class="field"><label for="pw-next">New password</label>
          <input id="pw-next" type="password" autocomplete="new-password"></div>
        <p class="muted">At least 12 characters. Changing it signs you out everywhere except here.</p>
        <button class="button" id="pw-save">Change my password</button>
        <span class="muted" id="pw-state"></span>
      </div>
    </div>
    <p class="muted">A password can also be set from the command line with
      <code>node scripts/set-password.mjs &lt;username&gt; --remote</code>, which lets
      someone choose their own rather than being given one.</p>`;

  // portrait
  for (const button of document.querySelectorAll('[data-avatar]')) {
    button.addEventListener('click', async () => {
      const id = button.dataset.avatar;
      const picked = await pickMedia();
      if (!picked) return;
      try {
        await api(`/users/${id}`, { method: 'PUT', body: JSON.stringify({ avatar_media_id: picked.id }) });
        toast('Portrait set. The author\u2019s pages will rebuild on the next publish.');
        router();
      } catch (err) { toast(err.message, 'error'); }
    });
  }
  $('#pw-save').addEventListener('click', async () => {
    const current = $('#pw-current').value;
    const next = $('#pw-next').value;
    $('#pw-state').textContent = '';
    try {
      await api('/me/password', { method: 'POST', body: JSON.stringify({ current, next }) });
      $('#pw-current').value = ''; $('#pw-next').value = '';
      toast('Password changed. Other sessions have been signed out.');
    } catch (err) { toast(err.message, 'error'); }
  });

  const addButton = $('#add-user');
  if (addButton) {
    const panel = $('#new-user');
    addButton.addEventListener('click', () => { panel.hidden = !panel.hidden; if (!panel.hidden) $('#nu-name').focus(); });
    $('#nu-cancel').addEventListener('click', () => { panel.hidden = true; });
    $('#nu-save').addEventListener('click', async () => {
      const payload = {
        display_name: $('#nu-name').value,
        login: $('#nu-login').value,
        email: $('#nu-email').value,
        role_title: $('#nu-title').value,
        role: $('#nu-role').value,
        with_password: $('#nu-pw').checked,
      };
      try {
        const res = await api('/users', { method: 'POST', body: JSON.stringify(payload) });
        if (res.password) showPassword(payload.display_name, res.login, res.password);
        else toast(`${payload.display_name} added. They have no password, so they cannot sign in.`);
        router();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  for (const button of document.querySelectorAll('[data-user-password]')) {
    button.addEventListener('click', async () => {
      const { userPassword: id, userName: name, userRole: role } = button.dataset;
      if (role === 'subscriber' && !confirm(
        `${name} has the "subscriber" role, which cannot sign in whatever password they have.\n\n`
        + 'Change the role to author or editor first, or this will have no effect.\n\nIssue one anyway?')) return;
      if (!confirm(`Give ${name} a new password?\n\nTheir current one stops working immediately and they are signed out everywhere.`)) return;
      try {
        const res = await api(`/users/${id}/password`, { method: 'POST' });
        showPassword(res.name, null, res.password);
        router();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  for (const button of document.querySelectorAll('[data-user-delete]')) {
    button.addEventListener('click', () => deleteUserFlow(button.dataset.userDelete, button.dataset.userName));
  }
  for (const button of document.querySelectorAll('[data-avatar-clear]')) {
    button.addEventListener('click', async () => {
      try {
        await api(`/users/${button.dataset.avatarClear}`, { method: 'PUT', body: JSON.stringify({ avatar_media_id: null }) });
        toast('Portrait removed.');
        router();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // byline — saved on blur or Enter, so there is no separate Save button
  for (const input of document.querySelectorAll('[data-role-title]')) {
    const save = async () => {
      if (input.value === input.defaultValue) return;
      try {
        await api(`/users/${input.dataset.roleTitle}`, { method: 'PUT', body: JSON.stringify({ role_title: input.value }) });
        input.defaultValue = input.value;
        toast('Byline saved.');
      } catch (err) { toast(err.message, 'error'); input.value = input.defaultValue; }
    };
    input.addEventListener('blur', save);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  }

  // role
  for (const select of document.querySelectorAll('[data-user-role]')) {
    select.addEventListener('change', async () => {
      try {
        await api(`/users/${select.dataset.userRole}`, { method: 'PUT', body: JSON.stringify({ role: select.value }) });
        toast('Role updated.');
      } catch (err) { toast(err.message, 'error'); router(); }
    });
  }

  function userRow(u) {
    const canEditProfile = isAdmin || state.me?.id === u.id || ['admin', 'editor'].includes(state.me?.role);
    return `
    <tr>
      <td>
        <div class="avatar-cell">
          ${u.avatar_key
            ? `<img src="/media/${esc(u.avatar_key)}" alt="">`
            : `<span class="avatar-initials">${esc(initialsOf(u.display_name))}</span>`}
        </div>
        ${canEditProfile ? `<div class="row-actions" style="visibility:visible">
          <span><button class="button-link" data-avatar="${u.id}">${u.avatar_key ? 'Change' : 'Set photo'}</button></span>
          ${u.avatar_key ? `<span class="delete"><button class="button-link" data-avatar-clear="${u.id}">Remove</button></span>` : ''}
        </div>` : ''}
      </td>
      <td class="column-title">
        <span class="row-title">${esc(u.display_name)}</span>
        <div class="muted">${esc(u.login)} &middot; ${esc(u.email || 'no email')}</div>
        ${isAdmin ? `<div class="row-actions">
          <span><button class="button-link" data-user-password="${u.id}" data-user-name="${esc(u.display_name)}" data-user-role="${esc(u.role)}">${u.can_sign_in ? 'New password' : 'Give a password'}</button></span>
          ${u.id !== state.me?.id ? `<span class="delete"><button class="button-link" data-user-delete="${u.id}" data-user-name="${esc(u.display_name)}">Delete</button></span>` : ''}
        </div>` : ''}
      </td>
      <td>
        <input type="text" data-role-title="${u.id}" value="${esc(u.role_title || '')}"
               placeholder="Contributor, Saharan Styles" style="width:100%"
               ${canEditProfile ? '' : 'disabled'}>
      </td>
      <td>
        <select data-user-role="${u.id}" ${isAdmin ? '' : 'disabled'}>
          ${['admin', 'editor', 'author', 'subscriber'].map((r) =>
            `<option value="${r}"${u.role === r ? ' selected' : ''}>${r}</option>`).join('')}
        </select>
      </td>
      <td>${u.posts}</td>
      <td>${u.can_sign_in ? 'Yes'
        : u.role === 'subscriber'
          ? `<span class="muted">No &mdash; subscribers cannot${u.has_password ? ', even with a password' : ''}</span>`
          : '<span class="muted">No password set</span>'}</td>
    </tr>`;
  }
}

/**
 * Deleting an author is two questions, not one: are you sure, and what
 * happens to what they wrote. The API refuses with the second until it is
 * answered, so the first attempt is deliberately allowed to fail.
 */
async function deleteUserFlow(id, name) {
  const attempt = async (query) => api(`/users/${id}${query}`, { method: 'DELETE' });

  if (!confirm(`Delete the account "${name}"?`)) return;

  try {
    await attempt('');
    toast(`${name} deleted.`);
  } catch (err) {
    if (!err.data?.needsChoice) { toast(err.message, 'error'); return; }

    const { posts, published, candidates } = err.data;
    const list = candidates.map((c, i) => `  ${i + 1}. ${c.display_name} (${c.role})`).join('\n');
    const answer = prompt(
      `${name} wrote ${posts} post(s)${published ? `, ${published} of them published` : ''}.\n\n`
      + `Type a number to give those posts to someone else:\n${list}\n\n`
      + 'Or type TRASH to move them all to the trash.',
      '1',
    );
    if (answer === null) return;

    let query = '';
    if (/^trash$/i.test(answer.trim())) {
      query = '?purge_posts=1';
    } else {
      const pick = candidates[Number(answer.trim()) - 1];
      if (!pick) { toast('That was not one of the options; nothing was deleted.', 'error'); return; }
      if (!confirm(`Give ${posts} post(s) to ${pick.display_name} and delete ${name}?`)) return;
      query = `?reassign=${pick.id}`;
    }

    try {
      const res = await attempt(query);
      toast(res.trashed
        ? `${name} deleted. Their ${posts} post(s) are in the trash.`
        : `${name} deleted. Their ${posts} post(s) kept, under a new byline.`);
    } catch (e2) { toast(e2.message, 'error'); return; }
  }
  router();
  refreshSummary();
}

const initialsOf = (name) =>
  String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

// ---------------------------------------------------------------- boot
function updateBadge(id, n) {
  const el = $(id);
  if (!el) return;
  el.hidden = !n;
  el.textContent = n;
}

async function refreshSummary() {
  try {
    const s = await api('/summary');
    state.summary = s;
    updateBadge('#pending-count', s.pendingComments);
    updateBadge('#message-count', s.newMessages);
  } catch { /* not signed in */ }
}

async function boot() {
  $('#me-name').textContent = state.me?.display_name || '';

  for (const li of document.querySelectorAll('#adminmenu li[data-route]')) {
    li.hidden = !maySee(li.dataset.route);
  }
  const deploy = await api('/deploy').catch(() => null);
  const h = deploy?.hook;
  let note = '';
  if (deploy && !deploy.configured) note = '· deploy hook not configured';
  else if (h && h.parses === false) note = `· deploy hook is not a URL (${h.length} chars, starts "${h.startsWith}")`;
  else if (h && h.looksLikeWorkersHook === false) note = `· deploy hook points at ${h.host}, not api.cloudflare.com`;
  $('#deploy-state').textContent = note;
  await refreshSummary();
  if (!location.hash) location.hash = '#/dashboard';
  else router();
}

(async function start() {
  const link = location.hash.match(/^#reset=([0-9a-f]{64})$/);
  if (link) { await openResetLink(link[1]); return; }
  try {
    const { user } = await api('/me');
    state.me = user;
    showApp();
    await boot();
  } catch {
    showLogin();
  }
})();
