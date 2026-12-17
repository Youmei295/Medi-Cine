import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react'

type GenreProps = Omit<ComponentPropsWithoutRef<'input'>, 'value'> & {
  options: string[]
  value: string
  onUpdate: (value: string) => void
}

// Keep the last, uncommitted entry in the submitted value too.
export function GenreInput({ options, value, onUpdate, className, ...input }: GenreProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const parts = value.split(',')
  const draft = parts.pop() ?? ''
  const selected = parts.map((part) => part.trim()).filter(Boolean)
  const available = options.filter((option) => !selected.some((tag) => tag.toLowerCase() === option.toLowerCase()))
  const query = draft.trim().toLowerCase()
  const matches = available.filter((option) => option.toLowerCase().includes(query))
  const listId = `${input.id}-options`

  function showMenu(visible: boolean) {
    setActive(-1)
    setOpen(visible)
  }

  function update(text: string, commit = false) {
    const entries = text.split(',')
    const pending = commit ? '' : entries.pop() ?? ''
    const tags = [...selected]
    for (const entry of entries) {
      const tag = entry.trim()
      if (tag && !tags.some((item) => item.toLowerCase() === tag.toLowerCase())) tags.push(tag)
    }
    onUpdate([...tags, pending].join(','))
  }

  function choose(genre: string) {
    update(genre, true)
    showMenu(false)
    inputRef.current?.focus()
  }

  const expanded = open && matches.length > 0
  const activeId = expanded && matches[active] ? `${listId}-${active}` : undefined
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  return (
    <div className="relative">
      <div
        className={`${className} flex min-h-11 cursor-text items-center gap-2 py-1 pr-2`}
        onPointerDown={(event) => {
          if ((event.target as Element).closest('button, input')) return
          event.preventDefault()
          inputRef.current?.focus()
          showMenu(true)
        }}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {selected.map((tag, index) => (
            <button key={tag} type="button" data-form-change aria-label={`Bỏ thể loại ${tag}`}
              className="flex max-w-full items-center gap-2 rounded-control bg-aisle px-2 py-1 text-caption hover:text-lamp"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onUpdate([...selected.filter((_, i) => i !== index), draft].join(','))
                inputRef.current?.focus()
                showMenu(false)
              }}>
              <span className="wrap-anywhere">{tag}</span><span aria-hidden="true">×</span>
            </button>
          ))}
          <input {...input} ref={inputRef} name="genres" required={!selected.length} value={draft}
            role="combobox" aria-autocomplete="list" aria-expanded={expanded} autoComplete="off"
            aria-controls={expanded ? listId : undefined} aria-activedescendant={activeId}
            className="min-h-8 min-w-16 flex-1 bg-transparent placeholder:text-dust/70 focus-visible:outline-none"
            placeholder={selected.length ? 'Thêm…' : 'Chọn hoặc nhập thể loại'}
            onFocus={() => showMenu(true)}
            onClick={() => showMenu(true)}
            onChange={(event) => { update(event.target.value); showMenu(true) }}
            onBlur={() => {
              showMenu(false)
              if (draft) update(draft, true)
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Escape' && expanded) {
                event.preventDefault()
                event.stopPropagation()
                showMenu(false)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                choose(matches[active] ?? draft)
              } else if (matches.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault()
                setOpen(true)
                const last = matches.length - 1
                if (event.key === 'ArrowDown') setActive(active >= last ? 0 : active + 1)
                else setActive(active <= 0 ? last : active - 1)
              }
            }}
          />
        </div>
        <button type="button" tabIndex={-1} aria-label="Danh sách thể loại" aria-expanded={expanded}
          disabled={!matches.length} className="grid size-8 shrink-0 place-items-center text-dust hover:text-screen disabled:opacity-40"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => { inputRef.current?.focus(); showMenu(!expanded) }}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className={expanded ? 'rotate-180' : ''}>
            <path d="m3 6 5 5 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {expanded && (
        <div id={listId} role="listbox" aria-label="Thể loại có sẵn"
          className="absolute inset-x-0 top-full z-10 mt-1.5 max-h-[calc(14.25rem+2px)] overflow-y-auto overscroll-contain rounded-control border border-seat-line bg-wall p-1 shadow-float"
          onMouseDown={(event) => event.preventDefault()}>
          {matches.map((genre, index) => (
            <button type="button" role="option" key={genre} data-form-change tabIndex={-1}
              id={`${listId}-${index}`} aria-selected={active === index}
              className="block w-full rounded-control px-3 py-2.5 text-left wrap-anywhere text-screen hover:bg-aisle aria-selected:bg-aisle aria-selected:text-lamp"
              onClick={() => choose(genre)}>
              {genre}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function MovieArtwork({ label, url, poster }: { label: string; url: string; poster?: boolean }) {
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => {
      setFailed(false)
      setSrc(url)
    }, 400)
    return () => clearTimeout(timer)
  }, [url])

  return (
    <div className={`relative grid place-items-center overflow-hidden rounded-control border border-dashed border-seat-line bg-house/60 text-dust ${poster ? 'aspect-[2/3]' : 'aspect-video'}`}>
      {url && src === url && !failed ? (
        <img src={src} alt={label} referrerPolicy="no-referrer" onError={() => setFailed(true)}
          className="absolute inset-0 size-full object-cover" />
      ) : (
        <div className="grid justify-items-center gap-1 px-2 text-center text-caption">
          <svg aria-hidden="true" className="mb-1 size-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="9" r="1.5" />
            <path d="m3 17 5-4 3 2 5-5 5 5" />
          </svg>
          <span>{label}</span>
          <span>{failed && src === url ? 'Không tải được ảnh' : poster ? '2:3' : '16:9'}</span>
        </div>
      )}
    </div>
  )
}
