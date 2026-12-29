// Read the preference before the first paint, including on a direct manual link.
const siteTheme = (() => {
  const key = 'nan-studio:pages-theme'
  const system = matchMedia('(prefers-color-scheme: dark)')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const root = document.documentElement
  let choice
  try { choice = localStorage.getItem(key) } catch {}
  const current = () => root.dataset.theme
  function apply() {
    const explicit = choice === 'dark' || choice === 'light'
    const dark = explicit ? choice === 'dark' : system.matches
    root.dataset.theme = dark ? 'dark' : 'light'
    for (const source of document.querySelectorAll('picture source[srcset*="-dark.png"]')) {
      source.media = dark ? 'all' : 'not all'
    }
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.title = dark ? '切换到浅色模式' : '切换到深色模式'
      if (button.classList.contains('theme-switch')) button.setAttribute('aria-label', button.title)
    }
  }
  apply()
  system.addEventListener('change', apply)
  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return
    choice = event.newValue
    apply()
  })

  // The moon and sun from the 29th second of the regression film.
  const sky = `<svg class="daylight" viewBox="0 0 26 26" aria-hidden="true">
    <g class="moon"><path d="M23 15A10.6 10.6 0 1 1 11 3a8.3 8.3 0 0 0 12 12Z"/><path d="M19 3V9M16 6H22"/></g>
    <g class="sun"><circle cx="13" cy="13" r="5"/><path d="M13 1V4M13 22V25M1 13H4M22 13H25M4 4L6 6M20 20L22 22M4 22L6 20M20 6L22 4"/></g>
  </svg>`
  function createTransition(host) {
    const layer = document.createElement('div')
    layer.className = 'daybreak'
    layer.setAttribute('aria-hidden', 'true')
    layer.innerHTML = '<div class="morning"></div>' + sky
    host.append(layer)
    const symbol = layer.querySelector('svg')
    const moon = symbol.querySelector('.moon')
    const sun = symbol.querySelector('.sun')
    const light = layer.firstElementChild
    const ease = x => {
      const u = Math.max(0, Math.min(1, x))
      return u * u * (3 - 2 * u)
    }
    // Both the film and the live control use this reversible timeline.
    return (t, x, y, size) => {
      layer.hidden = t <= 0 || t >= 1
      if (layer.hidden) return
      const rise = ease(Math.min(t, 1 - t) / .42)
      const day = ease((t - .38) / .24)
      const scale = 1 + 2.6 * rise
      layer.style.opacity = ease(Math.min(t, 1 - t) / .25)
      light.style.opacity = day
      symbol.style.width = symbol.style.height = size + 'px'
      symbol.style.transform = 'translate(-50%, -50%) translate(' + x*(1-rise) + 'px,' + y*(1-rise) + 'px) scale('+scale+')'
      moon.style.opacity = 1 - day
      moon.style.transform = 'rotate(' + day*45 + 'deg) scale(' + (1-day*.6) + ')'
      sun.style.opacity = day
      sun.style.transform = 'rotate(' + ((day-1)*70) + 'deg) scale(' + (.4+day*.6) + ')'
    }
  }

  const transitions = new WeakMap()
  let busy = false
  function switchTheme(button) {
    if (busy) return
    const target = current() === 'dark' ? 'light' : 'dark'
    function commit() {
      choice = target
      try { localStorage.setItem(key, choice) } catch {}
      apply()
    }
    if (reduced.matches) return commit()
    const icon = button.querySelector('svg').getBoundingClientRect()
    const dx = icon.x + icon.width / 2 - root.clientWidth / 2
    const dy = icon.y + icon.height / 2 - innerHeight / 2
    const host = document.fullscreenElement || document.body
    if (!transitions.has(host)) transitions.set(host,createTransition(host))
    const draw = transitions.get(host)
    const start = performance.now()
    let changed = false
    busy = true
    function frame(now) {
      const t = Math.min(1, (now - start) / 1150)
      if (!changed && t >= .5) {
        commit()
        changed = true
      }
      draw(target === 'light' ? t : 1 - t, dx, dy, icon.width)
      if (t < 1) requestAnimationFrame(frame)
      else busy = false
    }
    requestAnimationFrame(frame)
  }
  document.addEventListener('DOMContentLoaded', () => {
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.insertAdjacentHTML('afterbegin', sky)
      button.addEventListener('click', () => switchTheme(button))
    }
    apply()
  })
  return {sky, createTransition}
})()
