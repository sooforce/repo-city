// Repo City extension: adds a "View as city" button on GitHub repository pages.
(() => {
  const SITE = 'https://sooforce.github.io/repo-city/';
  // First path segments that are GitHub pages, not user or organization names.
  const RESERVED = new Set(['settings', 'orgs', 'organizations', 'marketplace', 'explore', 'topics', 'trending', 'collections', 'notifications',
    'pulls', 'issues', 'search', 'login', 'logout', 'signup', 'join', 'sessions', 'new', 'features', 'pricing', 'enterprise', 'team',
    'about', 'readme', 'sponsors', 'apps', 'codespaces', 'copilot', 'dashboard', 'stars', 'watching', 'account', 'site', 'security', 'customer-stories', 'resources', 'solutions']);
  const ID = 'repo-city-button';

  function currentRepo() {
    const parts = location.pathname.split('/').filter(Boolean);
    if (parts.length < 2 || RESERVED.has(parts[0].toLowerCase())) return null;
    if (!document.querySelector('meta[name="octolytics-dimension-repository_nwo"], meta[name="go-import"]') && !document.querySelector('#repository-container-header')) return null;
    let ref = null;
    if (parts[2] === 'tree' && parts[3]) ref = parts.slice(3).join('/');
    return { repo: `${parts[0]}/${parts[1].replace(/\.git$/, '')}`, ref };
  }

  function link(r) {
    const q = new URLSearchParams({ repo: r.repo });
    if (r.ref) q.set('ref', r.ref);
    return SITE + '?' + q.toString().replace('%2F', '/');
  }

  function icon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '16'); svg.setAttribute('height', '16'); svg.setAttribute('aria-hidden', 'true');
    for (const d of ['M12 2 21 7v10l-9 5-9-5V7z', 'M12 12 21 7M12 12v10M12 12 3 7']) {
      const p = document.createElementNS(ns, 'path'); p.setAttribute('d', d); svg.append(p);
    }
    return svg;
  }

  function place() {
    const r = currentRepo();
    const existing = document.getElementById(ID);
    if (!r) { if (existing) existing.remove(); return; }
    const href = link(r);
    if (existing) { existing.href = href; return; }
    const a = document.createElement('a');
    a.id = ID; a.href = href; a.target = '_blank'; a.rel = 'noopener';
    a.title = 'Open this repository as a 3D city';
    a.append(icon(), document.createTextNode('View as city'));
    const actions = document.querySelector('ul.pagehead-actions');
    if (actions) {
      const li = document.createElement('li');
      a.className = 'repo-city-btn btn btn-sm';
      li.append(a);
      actions.prepend(li);
      li.id = ID + '-li';
      a.id = ID;
    } else {
      a.className = 'repo-city-btn repo-city-floating';
      document.body.append(a);
    }
  }

  // GitHub navigates without full page loads, so re-check after each navigation.
  let last = '';
  const tick = () => {
    if (location.href !== last || !document.getElementById(ID)) { last = location.href; place(); }
  };
  document.addEventListener('turbo:load', tick);
  document.addEventListener('pjax:end', tick);
  new MutationObserver(() => { if (location.href !== last) tick(); }).observe(document.documentElement, { childList: true, subtree: true });
  tick();
})();
