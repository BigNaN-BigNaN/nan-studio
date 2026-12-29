// All shots are functions of the playhead. Scrubbing never changes the visitor's theme.
(() => {
  const film = document.getElementById('dawn')
  const find = selector => film.querySelector(selector)
  const screen = find('.screen')
  const stage = find('.stage')
  const board = find('.board')
  const clip = find('.excerpt')
  const sourceLabel = find('.source-label')
  const cursor = find('.pointer')
  const click = find('.pointer circle')
  const caption = find('.subtitles')
  const cards = Array.from(film.querySelectorAll('.material'))
  const chat = find('.conversation')
  const text = find('.selected-text')
  const menu = find('.context-action')
  const marquee = find('.marquee')
  const create = find('.create')
  const picker = find('.recipient')
  const layer = find('.review-layer')
  const review = find('.review')
  const input = find('.instruction div')
  const wires = find('.wires')
  const task = find('.work')
  const status = find('.status')
  const file = find('.output-file')
  const delivery = find('.delivery')
  const finale = find('.finale')
  const message = find('.finale strong')
  const action = find('.finale button')
  const play = find('.play')
  const range = find('input')
  const timer = find('output')
  const fullscreen = find('.fullscreen')
  const duration = Number(range.max)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let time = 0
  let playing = false
  let previous = 0
  let request
  let userControlled = false
  let ready = false
  let visible = false

  find('.mini-switch').innerHTML = siteTheme.sky
  for (const line of document.querySelectorAll('.intro h1, .intro p')) {
    find('.mini-copy').append(line.cloneNode(true))
  }
  const drawLight = siteTheme.createTransition(screen)
  let narrow = false
  let scale = 1
  const observer = new ResizeObserver(([entry]) => {
    const width = entry.contentRect.width
    narrow = width <= 520
    scale = width / 1200
    stage.style.transform = 'scale(' + scale + ')'
    draw(time)
  })
  observer.observe(screen)

  const captions = [
    [4.55, 7.45, '从讨论里，单独留下这一句。'],
    [7.55, 10.50, '框选旧片、首页和设计要求。'],
    [15.80, 18.08, '让开发助手把这一秒用在官网上。'],
  ]
  const moves = [
    [3.26, 854, 290], [4.32, 476, 436], [4.63, 476, 436], [5.40, 984, 436],
    [5.86, 984, 436], [6.18, 913, 512], [6.45, 913, 512],
    [7.56, 26, 64], [7.83, 26, 64], [8.92, 768, 493],
    [9.65, 460, 540], [10.06, 460, 540], [10.45, 726, 366], [10.80, 726, 366],
    [11.63, 889, 261], [12.42, 889, 261], [13.12, 835, 394], [14.62, 835, 394],
    [15.12, 915, 507], [15.52, 915, 507], [16.12, 998, 430],
    [17.15, 998, 430], [17.65, 1060, 322], [18.10, 1060, 322],
    [18.78, 932, 263], [19.08, 932, 263], [19.82, 1099, 69], [20.30, 1099, 69]
  ]
  const clicks = [5.54, 6.35, 9.90, 10.66, 15.32, 17.89, 20.08]
  const directive = '把第 29 秒那次天亮，用在官网的主题切换上。别带时钟数字。'
  const clamp = t => Math.min(1, Math.max(0, t))
  function mix(t, a, b) {
    const u = clamp((t-a) / (b-a))
    return u*u*(3-2*u)
  }
  function show(el, opacity) {
    el.style.visibility = opacity > 0 ? 'visible' : 'hidden'
    el.style.opacity = opacity
  }
  const shift = (x, y, s=1) => 'translate('+x+'px,'+y+'px) scale('+s+')'
  const stamp = seconds => '00:' + String(Math.floor(seconds)).padStart(2, '0')

  function point(t) {
    const i = moves.findIndex(move => move[0] > t)
    show(cursor, mix(t,3.26,3.60) * (1-mix(t,20.14,20.30)))
    if (i < 1) return
    const [from, x, y] = moves[i-1]
    const [end, x2, y2] = moves[i]
    const p = mix(t,from,end)
    const adjust = narrow && t>=14.62 && t<16.12 ? 70*mix(t,14.62,15.12)*(1-mix(t,15.52,16.12)) : 0
    cursor.style.transform = shift(x+(x2-x)*p+adjust, y+(y2-y)*p)
    const press = clicks.find(c => t>=c && t<c+.32)
    const radius = press ? (t-press)/.32 : 1
    click.setAttribute('r', 4+radius*31)
    click.style.opacity = 1-radius
  }

  let lastClipTime
  function draw(t) {
    const during = (a,b,c,d) => mix(t,a,b)*(1-mix(t,c,d))
    // Shrink the real opening shot to the preview rectangle on the first card.
    const pull = mix(t,2.25,3.48)
    const focus = during(2.25,3.48,6.58,7.44)
    board.style.transform = shift(28*focus,72*focus)
    clip.style.transform = shift(70*pull+28*focus,154*pull+72*focus,1-.752*pull)
    clip.style.borderRadius = 32*pull+'px'
    show(sourceLabel,1-mix(t,1.88,2.24))
    const sourceTime = 28.60 + Math.min(.79,t*.40)
    if (clip.contentWindow.drawExcerpt && sourceTime !== lastClipTime) {
      clip.contentWindow.drawExcerpt(sourceTime)
      lastClipTime = sourceTime
    }
    show(clip, 1-mix(t,17.98,18.62))
    show(chat, focus)
    text.style.setProperty('--selected', 100*mix(t,4.63,5.40)+'%')
    show(menu, during(5.55,5.76,6.36,6.52))
    const excerpt = mix(t,6.36,7.27)
    show(cards[1], 1-focus)
    show(cards[2], excerpt)
    cards[2].style.transform = shift(350*(1-excerpt),-98*(1-excerpt),.8+.2*excerpt)
    const selecting = mix(t,7.83,8.92)
    show(marquee, during(7.81,7.93,8.96,9.12))
    marquee.style.width = 742*selecting+'px'
    marquee.style.height = 429*selecting+'px'
    cards.forEach((card,i) => card.classList.toggle('picked', t >= [8.14,8.45,8.62][i] && t < 15.5))
    show(create, during(8.99,9.27,9.92,10.08))
    show(picker, during(9.94,10.12,10.69,10.84))

    const open = during(10.76,11.16,15.36,15.76)
    show(layer, open)
    review.style.transform = shift(0,30*(1-open),.94+.06*open)
    const typed = directive.slice(0,Math.ceil(directive.length*clamp((t-11.72)/1.25)))
    if (input.textContent !== typed) input.textContent = typed
    show(wires, mix(t,15.5,15.86))
    wires.style.strokeDashoffset = -Math.min(t,17)*42
    show(task, mix(t,15.55,16))
    const state = t < 16.95 ? '执行中' : '✓ 已完成'
    if (status.textContent !== state) status.textContent = state
    show(file, mix(t,16.94,17.12))

    const reveal = mix(t,17.98,18.65)
    show(delivery, reveal)
    const zoom = mix(t,21.96,23.28)
    delivery.style.transform = shift(942*(1-reveal)-74*zoom,300*(1-reveal)-410*zoom,.16+.84*reveal+.124*zoom)
    delivery.style.bottom = -300*zoom+'px'
    delivery.classList.toggle('day', t>=20.85)
    drawLight((t-20.1)/1.5,499*scale,-268.5*scale,39*scale)
    const line = captions.find(([a,b]) => t>=a && t<b)
    const opacity = line ? during(line[0],line[0]+.17,line[1]-.17,line[1]) : 0
    if (line && caption.textContent !== line[2]) caption.textContent = line[2]
    show(caption,opacity)
    caption.style.transform = 'translate(-50%,'+12*(1-opacity)+'px)'
    point(t)
    // The preview card itself becomes the live end screen, including the button.
    finale.hidden = t < 18.6
    finale.inert = t < 23.62
    if (!finale.hidden) {
      const inset = 1-zoom
      finale.style.transform = 'translate('+5.5*inset+'%,'+(365/675*100)*inset+'%) scale('+(1-.11*inset)+')'
      finale.style.borderRadius = 1.8*inset+'cqi'
      finale.style.opacity = mix(t,18.6,18.87)
      finale.classList.toggle('night',t<20.85)
      finale.style.setProperty('--landing',100*mix(t,22.3,23.35)+'%')
      show(message,mix(t,22.44,23.06))
      show(action,mix(t,23.15,23.62))
    }
    stage.hidden = zoom === 1
    range.value = t
    timer.textContent = stamp(t)+' / '+stamp(duration)
  }

  function setPlaying(on) {
    cancelAnimationFrame(request)
    playing = on
    if (on && time >= duration) draw(time=0)
    play.title = on ? '暂停' : '播放'
    play.setAttribute('aria-label',play.title)
    play.querySelector('path').setAttribute('d',on?'M6 4H10V20H6ZM14 4H18V20H14Z':'M6 4L20 12L6 20Z')
    if (on) {
      previous = performance.now()
      request = requestAnimationFrame(frame)
    }
  }
  function frame(now) {
    time = Math.min(duration, time + Math.max(0,now-previous)/1000)
    previous = now
    draw(time)
    if (time >= duration) setPlaying(false)
    else request = requestAnimationFrame(frame)
  }
  function toggle() {
    userControlled = true
    setPlaying(!playing)
  }
  play.onclick = toggle
  screen.onclick = event => { if (!finale.contains(event.target)) toggle() }
  find('.replay').onclick = () => {
    userControlled = true
    draw(time=0)
    setPlaying(true)
  }
  range.oninput = () => {
    userControlled = true
    draw(time=Number(range.value))
    if (time === duration) setPlaying(false)
  }
  film.onkeydown = event => {
    if (event.target.closest('button,input')) return
    if (event.code === 'Space') { event.preventDefault(); toggle() }
  }
  fullscreen.hidden = !document.fullscreenEnabled
  fullscreen.onclick = () => document.fullscreenElement ? document.exitFullscreen() : film.requestFullscreen()
  document.addEventListener('fullscreenchange', () => {
    fullscreen.setAttribute('aria-label',document.fullscreenElement?'退出全屏':'全屏')
  })
  document.addEventListener('visibilitychange', () => {previous=performance.now()})
  function start() {
    if (ready && visible && !userControlled && !reduced.matches) setPlaying(true)
  }
  function loaded() {
    ready = true
    draw(time)
    film.classList.add('ready')
    start()
  }
  if (clip.contentWindow.drawExcerpt) loaded()
  else clip.addEventListener('excerptready',loaded,{once:true})
  draw(time)
  reduced.addEventListener('change', () => { if (reduced.matches) setPlaying(false) })
  const visibility = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.intersectionRatio >= .4)) {
      visibility.disconnect()
      visible = true
      start()
    }
  }, {threshold:.4})
  visibility.observe(screen)
})()
