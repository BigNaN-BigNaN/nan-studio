// The recorded workbench stays on the video clock. Only a visitor can change the site theme.
(() => {
  const film = document.getElementById('dawn')
  const find = selector => film.querySelector(selector)
  const screen = find('.screen')
  const video = find('video')
  const finale = find('.finale')
  const play = find('.play')
  const range = find('input')
  const timer = find('output')
  const fullscreen = find('.fullscreen')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const stamp = seconds => '00:' + String(Math.floor(seconds)).padStart(2,'0')
  let manual = false
  let frame

  function sync() {
    const duration = video.duration
    if (!Number.isFinite(duration)) return
    const time = video.currentTime
    range.value = time
    timer.textContent = stamp(time) + ' / ' + stamp(duration)
    const end = video.ended || time >= duration
    const fade = reduced.matches ? Number(end) : Math.min(1, Math.max(0, 1 - (duration-time)/.6))
    finale.hidden = !fade
    finale.inert = !end
    finale.style.opacity = fade
  }
  function update() {
    sync()
    if (!video.paused) frame = requestAnimationFrame(update)
  }
  function controls() {
    cancelAnimationFrame(frame)
    play.title = video.paused ? '播放' : '暂停'
    play.setAttribute('aria-label',play.title)
    play.querySelector('path').setAttribute('d',video.paused?'M6 4L20 12L6 20Z':'M6 4H10V20H6ZM14 4H18V20H14Z')
    update()
  }
  function start() {
    // Autoplay may be disabled by the browser. Keep the play control available.
    video.play().catch(controls)
  }
  function toggle() {
    manual = true
    if (video.paused) start()
    else video.pause()
  }
  video.addEventListener('play',controls)
  video.addEventListener('pause',controls)
  video.addEventListener('ended',controls)
  video.addEventListener('seeked',sync)
  function ready() {
    video.controls = false
    find('figcaption').hidden = false
    range.max = video.duration
    controls()
  }
  if (video.readyState >= 1) ready()
  else video.addEventListener('loadedmetadata',ready,{once:true})
  play.onclick = toggle
  screen.onclick = event => {
    if (!video.controls && !finale.contains(event.target)) toggle()
  }
  screen.onkeydown = event => {
    if (event.code === 'Space' && event.target === screen) {
      event.preventDefault()
      toggle()
    }
  }
  find('.replay').onclick = () => {
    manual = true
    video.currentTime = 0
    sync()
    start()
  }
  range.oninput = () => {
    manual = true
    video.currentTime = Number(range.value)
    sync()
  }
  fullscreen.hidden = !document.fullscreenEnabled
  fullscreen.onclick = () => document.fullscreenElement ? document.exitFullscreen() : film.requestFullscreen()
  document.addEventListener('fullscreenchange', () => {
    fullscreen.setAttribute('aria-label', document.fullscreenElement ? '退出全屏' : '全屏')
  })
  reduced.addEventListener('change', () => { if (reduced.matches) video.pause() })
  const visibility = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.intersectionRatio >= .4)) return
    visibility.disconnect()
    if (!manual && !reduced.matches) start()
  }, {threshold:.4})
  visibility.observe(screen)
})()
