// Bridges the interactive canvas story iframe with the homepage player bar.
(() => {
  const film = document.getElementById('dawn')
  if (!film) return
  const find = selector => film.querySelector(selector)
  const screen = find('.screen')
  const frame = find('iframe')
  const caption = find('figcaption')
  const play = find('.play')
  const range = find('input')
  const timer = find('output')
  const fullscreen = find('.fullscreen')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const stamp = seconds => {
    const sec = Math.max(0, Math.floor(seconds + 0.0001))
    return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0')
  }

  let player = null
  let manual = false
  let visible = false
  let pendingSeek = null

  function sync(state) {
    if (!state) return
    range.max = state.duration
    range.value = state.time.toFixed(2)
    timer.textContent = stamp(state.time) + ' / ' + stamp(state.duration)
    play.title = state.playing ? '暂停' : '播放'
    play.setAttribute('aria-label', play.title)
    play.querySelector('path').setAttribute(
      'd',
      state.playing ? 'M6 4H10V20H6ZM14 4H18V20H14Z' : 'M6 4L20 12L6 20Z',
    )
  }

  function connect() {
    if (player) return true
    const api = frame.contentWindow?.storyPlayer
    if (!api) return false
    player = api
    caption.hidden = false
    player.onState(sync)
    if (pendingSeek !== null) {
      player.seek(pendingSeek)
      pendingSeek = null
    }
    if (visible && !manual && !reduced.matches) player.play()
    return true
  }

  frame.addEventListener('load', connect)
  connect()

  play.onclick = () => {
    manual = true
    if (connect()) player.toggle()
  }
  screen.onkeydown = event => {
    if (event.code === 'Space' && event.target === screen) {
      event.preventDefault()
      manual = true
      if (connect()) player.toggle()
    }
  }
  find('.replay').onclick = () => {
    manual = true
    if (connect()) player.replay()
  }
  range.oninput = () => {
    manual = true
    const next = Number(range.value)
    if (connect()) player.seek(next)
    else pendingSeek = next
  }
  fullscreen.hidden = !document.fullscreenEnabled
  fullscreen.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : film.requestFullscreen())
  document.addEventListener('fullscreenchange', () => {
    fullscreen.setAttribute('aria-label', document.fullscreenElement ? '退出全屏' : '全屏')
  })
  reduced.addEventListener('change', () => {
    if (reduced.matches && player) player.pause()
  })

  const visibility = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.intersectionRatio >= 0.4)) return
    visible = true
    visibility.disconnect()
    if (connect() && !manual && !reduced.matches) player.play()
  }, { threshold: 0.4 })
  visibility.observe(screen)
})()
