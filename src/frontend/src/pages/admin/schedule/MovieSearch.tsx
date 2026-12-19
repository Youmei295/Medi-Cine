import { useId, useState } from 'react'
import type { Movie } from '../../../types/api'
import { fold } from '../../../lib/movieFilters'
import { CatalogueIcon } from '../CatalogueControls'

interface Props {
  id: string
  movies: Movie[]
  value: string
  query: string
  onChange: (id: string, text: string) => void
  error?: string
  required?: boolean
}

export function MovieSearch({ id, movies, value, query, onChange, error, required }: Props) {
  const list = useId()
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(-1)
  const title = movies.find((m) => m.id === value)?.title ?? query
  const options = movies.filter((m) => value || fold(m.title).includes(fold(query.trim())))
  function choose(movie: Movie) {
    onChange(movie.id, movie.title)
    setOpen(false)
    setIndex(-1)
  }
  return (
    <div className="relative min-w-0 flex-1">
      {required && <label htmlFor={id} className="mb-1.5 block font-semibold">Phim <span className="text-velvet">*</span></label>}
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-dust"><CatalogueIcon name="search" /></span>
        <input role="combobox" aria-label={required ? 'Phim' : 'Tìm phim'} autoComplete="off" id={id}
          type="search" name="movieId" aria-expanded={open} aria-autocomplete="list" aria-controls={open ? list : undefined}
          aria-activedescendant={open && options[index] ? `${list}-${index}` : undefined}
          aria-invalid={!!error} aria-required={required} aria-describedby={error ? `${id}-error` : undefined}
          className={`w-full rounded-control border bg-house pr-3 pl-10 placeholder:text-dust focus:border-lamp focus-visible:outline-none ${error ? 'border-velvet' : 'border-seat-line'} ${required ? 'h-11' : 'h-10 text-sm'}`}
          placeholder={required ? 'Tìm và chọn phim…' : 'Tìm phim…'} value={title}
          onFocus={(e) => { setOpen(true); e.target.select() }} onClick={() => setOpen(true)}
          onBlur={() => { setOpen(false); setIndex(-1) }}
          onChange={(e) => { onChange('', e.target.value); setOpen(true); setIndex(-1) }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false) }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setOpen(true)
              const next = Math.max(0, Math.min(options.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))
              setIndex(next)
              requestAnimationFrame(() => document.getElementById(`${list}-${next}`)?.scrollIntoView({ block: 'nearest' }))
            }
            if (e.key === 'Enter' && open) {
              e.preventDefault()
              if (options[Math.max(index, 0)]) choose(options[Math.max(index, 0)])
            }
          }} />
      </div>
      {open && (
        <div role="listbox" id={list} aria-label="Gợi ý phim" className="absolute z-30 mt-1 max-h-56 w-full overflow-auto rounded-control border border-seat-line bg-wall p-1 shadow-xl">
          {options.map((m, i) => (
            <button key={m.id} type="button" data-form-change={required || undefined} tabIndex={-1} role="option" id={`${list}-${i}`} aria-selected={m.id === value}
              className={`block w-full rounded-control px-3 py-2 text-left text-sm wrap-anywhere hover:bg-aisle ${index === i ? 'bg-aisle' : ''} ${m.id === value ? 'text-lamp' : ''}`}
              onMouseDown={(e) => e.preventDefault()} onClick={() => choose(m)}>{m.title}</button>
          ))}
          {!options.length && <p className="px-3 py-2 text-sm text-dust">Không tìm thấy phim.</p>}
        </div>
      )}
      {error && <p className="text-caption text-velvet" id={`${id}-error`}>{error}</p>}
    </div>
  )
}
