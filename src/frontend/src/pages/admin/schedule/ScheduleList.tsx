import { useRef, useState } from 'react'
import { Button, FormDialog, StatusBadge } from '../../../components/ui'
import { dateKey, formatDate, formatShortDate, formatTime } from '../../../lib/format'
import type { Movie, Showtime } from '../../../types/api'
import { CatalogueIcon } from '../CatalogueControls'
import { Poster } from '../MovieCatalogue'
import { editable, labels, phase, prices, timeOn } from './schedule'

interface Actions {
  now: number
  busy: boolean
  canCreate: boolean
  polling?: string
  check: (id: string) => void
  edit: (s: Showtime) => void
  copy: (s: Showtime) => void
  cancel: (s: Showtime) => void
  details: (s: Showtime) => void
}

function Status({ show, actions }: { show: Showtime; actions: Actions }) {
  const state = phase(show, actions.now)
  return (
    <div>
      <StatusBadge status={state === 'PLAYING' ? 'NOW_SHOWING' : state} labelOverride={labels[state]}
        className={state === 'PLAYING' ? 'border-lamp! text-lamp!' : ''} />
      {show.cancellationStatus === 'PROCESSING' && <div className="mt-1 text-caption text-dust">
        Đang xử lý huỷ vé
        {actions.polling !== show.id && <button className="block underline" onClick={() => actions.check(show.id)}>Kiểm tra lại</button>}
      </div>}
      {show.cancellationStatus === 'COMPLETED' && <p className="text-caption text-dust">Đã huỷ xong</p>}
    </div>
  )
}

const icon = 'grid size-9 place-items-center rounded-control text-dust hover:bg-aisle hover:text-screen disabled:opacity-50'
const item = 'block w-full rounded-control px-3 py-2 text-left text-sm hover:bg-aisle'

function RowActions({ show, name, actions }: { show: Showtime; name: string; actions: Actions }) {
  const [menu, setMenu] = useState<'above' | 'below'>()
  const trigger = useRef<HTMLButtonElement>(null)
  const canEdit = editable(show, actions.now)
  function close() {
    setMenu(undefined)
    trigger.current?.focus({ preventScroll: true })
  }
  return (
    <div className="relative flex justify-end gap-1" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(undefined) }}
      onKeyDown={(e) => { if (menu && e.key === 'Escape') close() }}>
      {canEdit ? <button title="Chỉnh sửa" data-row-action="edit" aria-label={`Chỉnh sửa ${name}`} className={icon}
        disabled={actions.busy} onClick={() => actions.edit(show)}><CatalogueIcon name="edit" /></button>
        : <span className="grid size-9 place-items-center text-dust" title="Suất đã bắt đầu hoặc đã đóng, không thể sửa">—</span>}
      <button ref={trigger} data-row-action="more" className={icon} aria-expanded={!!menu} aria-label={`Thao tác khác cho ${name}`}
        disabled={actions.busy} onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true })
          const { bottom, top } = e.currentTarget.getBoundingClientRect()
          setMenu(menu ? undefined : window.innerHeight - bottom < 155 && top > 155 ? 'above' : 'below')
        }}><CatalogueIcon name="more" /></button>
      {menu && <div className={`absolute right-0 z-20 w-48 rounded-control border border-seat-line bg-wall p-1 shadow-lg ${menu === 'above' ? 'bottom-full' : 'top-full'}`}>
        <button className={item} onClick={() => { close(); actions.details(show) }}>Xem chi tiết</button>
        <button className={item} disabled={!actions.canCreate} onClick={() => { close(); actions.copy(show) }}>Nhân bản suất</button>
        {canEdit && <button className={`${item} border-t border-aisle text-velvet`} data-row-action="cancel"
          onClick={() => { close(); actions.cancel(show) }}>Huỷ suất chiếu</button>}
      </div>}
    </div>
  )
}

interface Props {
  shows: Showtime[]
  movies: Map<string, Movie>
  nameOf: (s: Showtime) => string
  actions: Actions
  allDates: boolean
}

export function ScheduleList({ shows, movies, nameOf, actions, allDates }: Props) {
  return (
    <div role="table" aria-label="Lịch chiếu" className="rounded-panel border border-aisle bg-wall">
      <div role="row" className="hidden grid-cols-[1.1fr_2.2fr_1fr_1.2fr_5rem] gap-3 px-4 py-3 text-caption font-semibold text-dust lg:grid">
        {['Giờ chiếu', 'Phim', 'Phòng chiếu', 'Trạng thái', 'Thao tác'].map((text) =>
          <span key={text} role="columnheader" className="last:text-right">{text}</span>)}
      </div>
      {shows.map((s) => {
        const movie = movies.get(s.movieId)
        const date = dateKey(s.startsAt)
        const title = movie?.title || 'Phim chưa có tên'
        const name = `${title} · ${formatTime(s.startsAt)} · ${nameOf(s)}`
        return (
          <div role="row" key={s.id} data-row-key={`${date} · ${formatTime(s.startsAt)} · ${nameOf(s)} · ${title}`}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-aisle p-4 text-sm first-of-type:border-none hover:bg-aisle/25 border-t max-lg:[&:nth-child(2)]:border-t-0 lg:grid-cols-[1.1fr_2.2fr_1fr_1.2fr_5rem]">
            <div role="cell" className="tabular">
              {allDates && <p className="text-caption text-dust">{formatShortDate(s.startsAt)}</p>}
              <strong>{formatTime(s.startsAt)} – {timeOn(s.endsAt, date)}</strong>
              <p className="mt-1 text-caption text-dust">Dọn đến {timeOn(s.occupiedUntil, date)}</p>
            </div>
            <div role="cell" className="flex min-w-0 items-center gap-3 max-lg:col-span-2 max-lg:row-start-1">
              <Poster key={movie?.posterUrl} src={movie?.posterUrl ?? null} />
              <div>
                <button onClick={() => actions.details(s)} className="text-left font-semibold wrap-anywhere hover:text-lamp">{title}</button>
                <p className="mt-1 text-caption text-dust">{s.format} · {prices[s.pricingCategory]}</p>
              </div>
            </div>
            <span role="cell" className="wrap-anywhere max-lg:max-w-32 max-lg:text-right">{nameOf(s)}</span>
            <div role="cell"><Status show={s} actions={actions} /></div>
            <div role="cell"><RowActions show={s} actions={actions} name={name} /></div>
          </div>
        )
      })}
    </div>
  )
}

export function ShowDetails({ show, movie, room, actions, onClose }: {
  show: Showtime; movie?: Movie; room: string; actions: Actions; onClose: () => void
}) {
  const date = dateKey(show.startsAt)
  return (
    <FormDialog readOnly title="Chi tiết suất chiếu" onClose={onClose}>
      <div className="flex gap-4">
        <Poster src={movie?.posterUrl ?? null} large />
        <div className="space-y-2 wrap-anywhere">
          <h3 className="text-step-1 font-bold">{movie?.title}</h3>
          <Status show={show} actions={actions} />
          <p>{room} · {show.format} · {prices[show.pricingCategory]}</p>
          <p>{formatDate(show.startsAt)} · {formatTime(show.startsAt)} – {timeOn(show.endsAt, date)}</p>
          <p className="text-caption text-dust">Dọn phòng {show.cleaningMinutes} phút đến {timeOn(show.occupiedUntil, date)}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {editable(show, actions.now) && <Button size="sm" disabled={actions.busy} onClick={() => actions.edit(show)}>Chỉnh sửa</Button>}
        <Button variant="secondary" size="sm" disabled={!actions.canCreate} onClick={() => actions.copy(show)}>Nhân bản suất</Button>
        {editable(show, actions.now) && <Button variant="danger" size="sm" disabled={actions.busy} onClick={() => actions.cancel(show)}>Huỷ suất chiếu</Button>}
      </div>
    </FormDialog>
  )
}
