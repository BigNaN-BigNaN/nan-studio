// The index and the HTML come from the same build. All searches stay on this page.
function setupManualSearch() {
  const trigger = document.querySelector('.find')
  const header = trigger.parentElement
  const contents = document.querySelector('.doc:not(.directory) .contents')
  if (contents) {
    const wide = matchMedia('(min-width: 1180px)')
    const place = () => wide.matches ? contents.prepend(trigger) : header.append(trigger)
    wide.onchange = place
    place()
  }
  const dialog = document.createElement('dialog')
  dialog.className = 'lookup'
  dialog.setAttribute('aria-label', '搜索使用手册')
  dialog.innerHTML = `
    <form method="dialog">
      <input type="search" autofocus placeholder="输入关键词，如接力、plan.create、expectedSeq"
        aria-label="搜索词" autocomplete="off" role="combobox" aria-expanded="true"
        aria-autocomplete="list" aria-controls="matches">
      <button aria-label="关闭搜索">${icon('close')}</button>
    </form>
    <p role="status"></p>
    <div id="matches" role="listbox" aria-label="搜索结果"></div>`
  document.body.append(dialog)
  const input = dialog.querySelector('input')
  const status = dialog.querySelector('p')
  const list = dialog.querySelector('#matches')
  const base = new URL('manual/', root)
  let selected

  function select(item) {
    selected?.setAttribute('aria-selected', 'false')
    selected = item
    if (!item) return input.removeAttribute('aria-activedescendant')
    input.setAttribute('aria-activedescendant', item.id)
    item.setAttribute('aria-selected', 'true')
    item.scrollIntoView({block: 'nearest'})
  }

  function showResults() {
    const query = input.value.trim().toLowerCase()
    const words = query.split(/\s+/)
    const matches = []
    for (const entry of manualIndex) {
      const title = entry.title.toLowerCase()
      const keywords = entry.keywords.toLowerCase()
      const summary = entry.summary.toLowerCase()
      if (!query && (entry.path.split('/').length > 2 || entry.path.includes('#'))) continue
      if (!words.every(word => [title, summary, keywords, entry.group.toLowerCase()].some(s => s.includes(word)))) continue
      const mcp = entry.group === 'CLI · MCP' ? keywords.split(' ')[0] : ''
      let score = 0
      if (query) {
        if (title === query || mcp === query) score = 5
        else if (title.startsWith(query) || mcp.startsWith(query)) score = 4
        else if (title.includes(query)) score = 3
        else if (summary.includes(query)) score = 2
        else if (mcp) score = 1
      }
      matches.push({entry, score, mcp})
    }
    matches.sort((a,b) => b.score - a.score)
    status.textContent = !query ? '手册目录' : matches.length ? `找到 ${matches.length} 个结果` : '没有匹配的条目，请尝试其他关键词。'
    list.replaceChildren(...matches.map(({entry, mcp}, i) => {
      const link = document.createElement('a')
      link.href = new URL(entry.path, base)
      link.id = 'match-' + i
      link.setAttribute('role', 'option')
      link.tabIndex = -1
      const name = document.createElement('strong')
      name.textContent = entry.title
      const group = document.createElement('span')
      group.textContent = entry.group
      const note = document.createElement('small')
      note.textContent = (mcp ? mcp + ' · ' : '') + entry.summary
      link.append(name, group, note)
      return link
    }))
    list.scrollTop = 0
    select(list.firstElementChild)
  }

  trigger.hidden = false
  trigger.onclick = () => {
    input.value = ''
    dialog.showModal()
    showResults()
    input.focus()
  }
  document.addEventListener('keydown', e => {
    if (e.key !== '/' || e.ctrlKey || e.altKey || e.metaKey || e.isComposing || document.querySelector('dialog[open]')) return
    e.preventDefault()
    trigger.click()
  })
  input.oninput = showResults
  input.onkeydown = e => {
    if (e.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      selected?.click()
    } else if (selected && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      select(e.key === 'ArrowDown' ? selected.nextElementSibling || list.firstElementChild :
        selected.previousElementSibling || list.lastElementChild)
    }
  }
  dialog.onclick = e => {
    if (e.target === dialog || e.target.closest('a')) dialog.close()
  }
}

if (typeof manualIndex !== 'undefined') setupManualSearch()
