const copy = document.querySelector('.cmd button')
if (copy) {
  let reset
  copy.onclick = async () => {
    const command = document.querySelector('code').textContent
    try {
      await navigator.clipboard.writeText(command)
      copy.querySelector('span').textContent = '已复制'
      clearTimeout(reset)
      reset = setTimeout(() => copy.querySelector('span').textContent = '复制', 1800)
    } catch {
      window.prompt('请复制安装命令', command)
    }
  }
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
