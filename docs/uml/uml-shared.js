(function () {
  const MODULES = [
    { id: 'm0', num: 'M0', label: '总览', href: './00-overview.html' },
    { id: 'm1', num: 'M1', label: '内核', href: './01-kernel.html' },
    { id: 'm2', num: 'M2', label: '工作流 FlowIR', href: './02-workflow.html' },
    { id: 'm3', num: 'M3', label: 'AgentRun / 引擎', href: './03-agent-run.html' },
    { id: 'm4', num: 'M4', label: '工作区 / 隔离', href: './04-workspace.html' },
    { id: 'm5', num: 'M5', label: 'sys-ops', href: './05-sys-ops.html' },
    { id: 'm6', num: 'M6', label: '持久化 / 恢复', href: './06-persistence.html' },
    { id: 'm7', num: 'M7', label: '网关 / client', href: './07-gateway.html' },
    { id: 'm8', num: 'M8', label: '配置 / Agent', href: './08-config.html' },
    { id: 'm9', num: 'M9', label: 'CLI', href: './09-cli.html' },
    { id: 'm10', num: 'M10', label: '通道 / 发布', href: './10-release.html' },
    { id: 'm11', num: 'M11', label: '测试 / 门禁', href: './11-testing-and-gates.html' },
    { id: 'm12', num: 'M12', label: 'Review / Web', href: './12-review-and-web.html' },
    { id: 'm13', num: 'M13', label: 'assets / native-loop', href: './13-assets-native.html' },
    { id: 'm14', num: 'M14', label: 'Agent 中心 / 单拉', href: './14-agent-center.html' },
    { id: 'm15', num: 'M15', label: '编排师 / Case', href: './15-assistant-case.html' },
    { id: 'm16', num: 'M16', label: 'Flow 编写面', href: './16-flow-authoring.html' },
    { id: 'm17', num: 'M17', label: 'IM 渠道预留', href: './17-channels-extensibility.html' },
    { id: 'm18', num: 'M18', label: 'Hub 联邦 / 远端工作区', href: './18-hub-federation.html' }
  ];
  window.NAN_UML_MODULES = MODULES;

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  async function renderMermaid() {
    if (!window.mermaid) return;
    const theme = document.documentElement.dataset.theme === 'light' ? 'default' : 'dark';
    window.mermaid.initialize({
      startOnLoad: false,
      theme,
      securityLevel: 'loose',
      fontFamily: 'var(--font-mono)'
    });
    const nodes = document.querySelectorAll('.mermaid');
    await window.mermaid.run({ nodes });
  }

  window.initUmlPage = function ({ activeModuleId, sections }) {
    const inShell = window.self !== window.top;
    if (inShell) document.body.classList.add('in-shell');

    const urlTheme = new URLSearchParams(window.location.search).get('theme');
    const savedTheme = (urlTheme === 'dark' || urlTheme === 'light')
      ? urlTheme
      : (localStorage.getItem('nan-uml-theme') || 'dark');
    document.documentElement.dataset.theme = savedTheme;

    const btnTheme = document.getElementById('btnTheme');
    if (btnTheme) {
      btnTheme.addEventListener('click', async () => {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        localStorage.setItem('nan-uml-theme', next);
        // re-render mermaid with new theme
        document.querySelectorAll('.mermaid').forEach((el) => {
          if (el.dataset.processed) {
            el.removeAttribute('data-processed');
            const src = el.dataset.src;
            if (src) el.textContent = src;
          }
        });
        await renderMermaid();
      });
    }

    window.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'nan-uml-theme' && (ev.data.theme === 'dark' || ev.data.theme === 'light')) {
        document.documentElement.dataset.theme = ev.data.theme;
        localStorage.setItem('nan-uml-theme', ev.data.theme);
      }
    });

    if (inShell) {
      document.addEventListener('click', (ev) => {
        const link = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
        if (!link) return;
        const href = link.getAttribute('href') || '';
        const matched = MODULES.find(m => m.href === href || m.href.replace('./', '') === href);
        if (matched) {
          ev.preventDefault();
          window.parent.postMessage({ type: 'nan-uml-navigate', moduleId: matched.id }, '*');
        }
      });
    }

    const secNavEl = document.getElementById('sectionNav');
    if (secNavEl && Array.isArray(sections)) {
      secNavEl.innerHTML = sections.map(s => (
        `<a class="toc-link" href="#${s.id}"><span class="nav-num">${escapeHtml(s.num)}</span><span>${escapeHtml(s.label)}</span></a>`
      )).join('');
    }

    // stash mermaid source for theme re-render
    document.querySelectorAll('.mermaid').forEach((el) => {
      el.dataset.src = el.textContent.trim();
    });

    // expand mermaid-src from adjacent diagram if empty details body uses data-copy
    document.querySelectorAll('.mermaid-wrap').forEach((wrap) => {
      const diagram = wrap.querySelector('.mermaid');
      const pre = wrap.querySelector('.mermaid-src pre');
      if (diagram && pre && !pre.textContent.trim()) {
        pre.textContent = diagram.dataset.src || diagram.textContent.trim();
      }
    });

    renderMermaid();
  };

  window.initUmlShell = function () {
    const urlTheme = new URLSearchParams(window.location.search).get('theme');
    const savedTheme = (urlTheme === 'dark' || urlTheme === 'light')
      ? urlTheme
      : (localStorage.getItem('nan-uml-theme') || 'dark');
    document.documentElement.dataset.theme = savedTheme;

    const nav = document.getElementById('shellNav');
    const frame = document.getElementById('shellFrame');
    const activePill = document.getElementById('shellActive');
    const btnTheme = document.getElementById('btnTheme');
    const btnNav = document.getElementById('btnNav');

    function loadModule(id) {
      const mod = MODULES.find(m => m.id === id) || MODULES[0];
      const theme = document.documentElement.dataset.theme;
      frame.src = mod.href + '?theme=' + theme;
      activePill.textContent = mod.num + ' · ' + mod.label;
      nav.querySelectorAll('a').forEach(a => {
        a.classList.toggle('active', a.dataset.id === mod.id);
      });
      history.replaceState(null, '', '#' + mod.id);
    }

    nav.innerHTML = '<div class="shell-nav-title">模块</div>' + MODULES.map(m => (
      `<a href="${m.href}" data-id="${m.id}"><span class="num">${escapeHtml(m.num)}</span>${escapeHtml(m.label)}</a>`
    )).join('');

    nav.addEventListener('click', (ev) => {
      const a = ev.target.closest('a[data-id]');
      if (!a) return;
      ev.preventDefault();
      loadModule(a.dataset.id);
    });

    if (btnTheme) {
      btnTheme.addEventListener('click', () => {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        localStorage.setItem('nan-uml-theme', next);
        frame.contentWindow && frame.contentWindow.postMessage({ type: 'nan-uml-theme', theme: next }, '*');
        // reload frame to re-theme mermaid cleanly
        const id = (location.hash || '#m0').slice(1);
        loadModule(id);
      });
    }

    if (btnNav) {
      btnNav.addEventListener('click', () => {
        document.getElementById('shellRoot').classList.toggle('nav-collapsed');
      });
    }

    window.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'nan-uml-navigate' && ev.data.moduleId) {
        loadModule(ev.data.moduleId);
      }
    });

    const start = (location.hash || '#m0').slice(1);
    loadModule(start || 'm0');
  };
})();
