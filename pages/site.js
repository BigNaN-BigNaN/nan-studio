// All paths are relative to this script so project Pages and local previews use the same links.
const root = new URL('.', document.currentScript.src)
const current = location.pathname.replace(/index\.html$/, '')
const icons = {
  home: 'M3 10L12 3L21 10V21H15V14H9V21H3Z',
  guide: 'M13 2L4 14H11L10 22L20 9H13Z',
  manual: 'M12 6Q7 3 2 5V19Q7 17 12 20Q17 17 22 19V5Q17 3 12 6V20',
  toggle: 'M4 6H20 M4 12H20 M4 18H20',
  close: 'M5 5L19 19 M19 5L5 19',
  arrow: 'M6 9L12 15L18 9',
  copy: 'M9 9H21V21H9Z M5 15H3V3H15V5',
}
function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}"/></svg>`
}

function link(path, label, symbol) {
  const href = new URL(path, root)
  const active = href.pathname === current ? ' aria-current="page"' : ''
  return `<a href="${href}"${active}>${symbol ? icon(symbol) : ''}${label}</a>`
}

function setupNavigation() {
  const sidebar = document.querySelector('.sidebar')
  const compact = matchMedia('(max-width: 800px)')
  sidebar.insertAdjacentHTML('beforeend', `
    <button class="theme-switch" type="button" data-theme-toggle aria-label="切换主题"></button>
    <button class="menu" type="button" aria-controls="site-nav" aria-expanded="false">${icon('toggle')}目录</button>
    <nav id="site-nav" aria-label="网站导航">
      ${link('', '主页', 'home')}
      ${link('guide/', '快速开始', 'guide')}
      ${link('manual/', '使用手册', 'manual')}
    </nav>
    <footer><a href="https://github.com/BigNaN-BigNaN/nan-studio">GitHub <span>↗</span></a></footer>
  `)

  const chapters = sidebar.querySelector('.chapters') || document.createElement('div')
  if (typeof manualChapters !== 'undefined') {
    chapters.className = 'chapters'
    chapters.innerHTML = manualChapters
    for (const a of chapters.querySelectorAll('a')) a.href = new URL(a.getAttribute('href'), root)
  }
  sidebar.querySelector('#site-nav').append(chapters)
  for (const summary of chapters.querySelectorAll('summary')) {
    summary.insertAdjacentHTML('beforeend', icon('arrow'))
  }

  const menu = sidebar.querySelector('.menu')
  function setMenu(open) {
    menu.setAttribute('aria-expanded', String(open))
    menu.innerHTML = open ? icon('close') + '收起' : icon('toggle') + '目录'
    sidebar.classList.toggle('expanded', open)
  }
  menu.onclick = () => setMenu(menu.getAttribute('aria-expanded') !== 'true')
  compact.onchange = () => setMenu(false)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && sidebar.classList.contains('expanded')) {
      setMenu(false)
      menu.focus()
    }
  })
  document.addEventListener('click', event => {
    if (sidebar.classList.contains('expanded') && (!sidebar.contains(event.target) || event.target.closest('a'))) {
      setMenu(false)
    }
  })
}

function setupContents(article) {
  const headings = [...article.querySelectorAll('h2[id]')]
  const contents = document.createElement('nav')
  contents.className = 'contents'
  contents.setAttribute('aria-label', '本页内容')
  contents.innerHTML = '<details><summary>本页内容' + icon('arrow') + '</summary></details>'
  const list = contents.firstElementChild
  const wide = matchMedia('(min-width: 1180px)')
  const links = headings.map(heading => {
    const a = document.createElement('a')
    a.href = '#' + heading.id
    a.textContent = heading.dataset.short || heading.textContent.replace(/#$/, '')
    list.append(a)
    return a
  })
  if (!links.length) return
  article.querySelector('header').after(contents)
  const sync = () => { list.open = wide.matches }
  wide.onchange = sync
  sync()
  contents.onclick = event => {
    if (!wide.matches && event.target.closest('a')) list.open = false
  }
  let previous
  function highlight() {
    const index = headings.findLastIndex(h => h.getBoundingClientRect().top <= 120)
    const bottom = scrollY > 0 && Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight
    // Short sections near the end may never reach the top of the viewport.
    const target = headings.findIndex((h, i) => links[i].hash === location.hash && h.getBoundingClientRect().top > 0)
    const selected = bottom ? (links[target] || links.at(-1)) : links[Math.max(0, index)]
    if (previous === selected) return
    previous?.removeAttribute('aria-current')
    selected.setAttribute('aria-current', 'location')
    previous = selected
  }
  addEventListener('scroll', highlight, {passive: true})
  addEventListener('resize', highlight)
  addEventListener('hashchange', highlight)
  highlight()
}

function setupCopy(block) {
  const button = document.createElement('button')
  button.type = 'button'
  button.innerHTML = icon('copy') + '<span aria-live="polite">复制</span>'
  button.setAttribute('aria-label', block.classList.contains('prompt') ? '复制提示词' : '复制命令')
  block.append(button)
  let timer
  const reset = () => { button.lastElementChild.textContent = '复制' }
  block.closest('.install')?.addEventListener('change', reset)
  button.onclick = async () => {
    const text = [...block.querySelectorAll('code')].find(code => code.getClientRects().length).textContent
    try {
      await navigator.clipboard.writeText(text)
      button.lastElementChild.textContent = '已复制'
      clearTimeout(timer)
      timer = setTimeout(reset, 1800)
    } catch {
      window.prompt('请手动复制', text)
    }
  }
}

function setupFigures(article) {
  const dialog = document.createElement('dialog')
  dialog.className = 'zoom'
  dialog.setAttribute('aria-label', '查看大图')
  dialog.innerHTML = '<button type="button" aria-label="关闭大图">' + icon('close') + '</button>'
  const image = new Image()
  document.body.append(dialog)
  dialog.onclick = e => {
    if (e.target === dialog || e.target.closest('button')) dialog.close()
  }
  for (const a of article.querySelectorAll('figure a, a.shot')) {
    a.onclick = event => {
      if (event.ctrlKey || event.metaKey || !dialog.showModal) return
      event.preventDefault()
      const thumbnail = a.querySelector('img')
      image.src = thumbnail.currentSrc || a.href
      image.alt = thumbnail.alt
      dialog.append(image)
      dialog.showModal()
      dialog.scrollTo(0, 0)
    }
  }
}

setupNavigation()
document.querySelectorAll('.cmd').forEach(setupCopy)
const article = document.querySelector('.doc')
if (article) {
  setupContents(article)
  if (article.querySelector('figure, a.shot')) setupFigures(article)
}

// Visibility only starts each film once. After that its own controls take over.
const demos = document.querySelectorAll('iframe[data-preview]')
if (demos.length) {
  const observer = new IntersectionObserver(entries => {
    for (const {target, intersectionRatio} of entries) {
      if (intersectionRatio < .4) continue
      observer.unobserve(target)
      // An iframe still loading will skip its preview when it initializes.
      target.removeAttribute('data-preview')
      target.contentWindow.startDemo?.()
    }
  }, {threshold: .4})
  for (const frame of demos) observer.observe(frame)
}

const demo = document.querySelector('iframe')
for (const button of document.querySelectorAll('[data-second]')) {
  button.onclick = () => {
    const seek = () => demo.contentWindow.playFrom(button.dataset.second)
    if (demo.contentWindow.playFrom) seek()
    else demo.addEventListener('load', seek, {once:true})
    demo.scrollIntoView({block:'center'})
  }
}
