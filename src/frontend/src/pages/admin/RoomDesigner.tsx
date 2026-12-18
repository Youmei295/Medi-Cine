import RoomDimensionInput from '../../components/admin/room-layout/RoomDimensionInput'
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { replaceRoomLayoutApi } from '../../api/adminRooms'
import { Button, ConfirmDialog, Field } from '../../components/ui'
import { FormErrorSummary } from '../../components/ui/StateViews'
import RoomLayoutGrid, { RoomLayoutTools } from '../../components/admin/room-layout/RoomLayoutGrid'
import SeatProperties from '../../components/admin/room-layout/SeatProperties'
import {
  allCells, layoutFrom, paint, relabel, resize, sameLayout,
  type Layout, type Area, type BrushTool, type Result,
} from '../../components/admin/room-layout/layoutChanges'
import { cellKey, coupleIssues } from '../../components/admin/room-layout/roomLayoutGeometry'
import {
  invalidLayout, invalidRoomFields, isRoomDimension, layoutWriteError, roomFieldIssue, type RoomFormFailure,
} from '../../components/admin/room-layout/roomLayoutErrors'
import type { AdminRoom, SeatConfig } from '../../types/api'
import { RoomStatus } from './RoomCatalogue'

interface Props {
  room: AdminRoom
  onSaved: (updated: AdminRoom) => void
  onEditInfo: () => void
  onClose: () => void
  onReload: () => void
  loading: boolean
}

const gridId = 'admin-room-grid'
const rowsId = 'admin-room-layout-rows'
const columnsId = 'admin-room-layout-columns'
const iconButton = 'grid size-10 shrink-0 place-items-center rounded-control text-dust hover:bg-aisle hover:text-screen disabled:opacity-35'
const menuItem = 'w-full rounded-control px-3 py-2 text-left text-caption hover:bg-aisle'

function useCanvasZoom(rows: number, columns: number) {
  const canvas = useRef<HTMLDivElement>(null)
  const [manual, setManual] = useState<number | 'fit'>()
  const [fit, setFit] = useState<number>()
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
      const ratio = Math.min(width / ((columns * 4 + 6) * rem), (height - 6 * rem) / ((rows * 3.875 + 2.5) * rem))
      setFit(Math.max(0.03, Math.min(1.15, Math.floor(ratio * 100) / 100)))
    })
    observer.observe(canvas.current!)
    return () => observer.disconnect()
  }, [rows, columns])
  // Keep large layouts editable until the user explicitly requests an overview.
  const zoom = manual === 'fit' ? fit ?? 1 : manual ?? Math.max(0.75, fit ?? 1)
  const fitted = fit !== undefined && zoom <= fit
  function fitToView() {
    setManual('fit')
    canvas.current?.scrollIntoView({ block: 'center' })
  }

  const controls = (
    <div role="group" aria-label="Thu phóng sơ đồ" className="flex items-center gap-1 text-caption">
      <button className={iconButton} aria-label="Thu nhỏ" disabled={zoom <= 0.1}
        onClick={() => setManual(Math.max(0.1, zoom - 0.1))}><span className="text-xl">−</span></button>
      <span className="tabular w-12 text-center font-semibold">{Math.round(zoom * 100)}%</span>
      <button className={iconButton} aria-label="Phóng to" disabled={zoom >= 2}
        onClick={() => setManual(Math.min(2, zoom + 0.1))}><span className="text-xl">+</span></button>
      <button className="ml-1 border-l border-seat-line pl-3 font-semibold hover:text-lamp"
        aria-pressed={fitted} onClick={fitToView}>Vừa khung</button>
    </div>
  )
  return { canvas, zoom, controls, fit: fitted }
}

export default function RoomDesigner({ room, onSaved, onClose, onEditInfo, onReload, loading }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const original = useMemo(() => layoutFrom(room), [room])
  const [history, setHistory] = useState<Layout[]>([original])
  const [index, setIndex] = useState(0)
  const layout = history[index]
  const { rows, columns, seats } = layout
  const [rowCount, setRowCount] = useState(String(rows))
  const [colCount, setColCount] = useState(String(columns))
  const [selection, setSelection] = useState<Area | null>(null)
  const [brush, setBrush] = useState<BrushTool>('SELECT')
  const [editing, setEditing] = useState<SeatConfig>()
  const [failure, setFailure] = useState<RoomFormFailure | null>(null)
  const [message, setMessage] = useState('')
  const [discard, setDiscard] = useState<'close' | 'reload'>()
  const [saving, setSaving] = useState(false)
  const moreButton = useRef<HTMLButtonElement>(null)
  const [more, setMore] = useState(false)
  const { canvas, zoom, controls, fit } = useCanvasZoom(rows, columns)
  const pendingSize = Number(rowCount) !== rows || Number(colCount) !== columns
  const dirty = pendingSize || !sameLayout(layout, original)
  const busy = saving || loading

  useLayoutEffect(() => {
    const element = dialog.current!
    const root = document.documentElement
    const overflow = root.style.overflow
    root.style.overflow = 'hidden'
    element.showModal()
    return () => {
      element.close()
      root.style.overflow = overflow
    }
  }, [])

  const { duplicates, counts, issues } = useMemo(() => {
    const labels = new Set<string>()
    const duplicates = new Set<string>()
    const counts = { REGULAR: 0, VIP: 0, SWEETBOX: 0, paused: 0, aisles: rows * columns - seats.size }
    for (const seat of seats.values()) {
      const label = seat.label.trim()
      if (labels.has(label)) duplicates.add(label)
      labels.add(label)
      counts[seat.type]++
      if (seat.operationalStatus === 'OUT_OF_SERVICE') counts.paused++
    }
    const issues = coupleIssues(seats, columns)
    counts.aisles -= counts.SWEETBOX - issues.length
    return { counts, duplicates, issues }
  }, [rows, columns, seats])

  function resetInputs(next: Layout) {
    setRowCount(String(next.rows))
    setColCount(String(next.columns))
  }

  function clearSelection() {
    setSelection(null)
    setMessage('')
    setFailure(null)
  }

  function apply(next: Result) {
    setFailure(null)
    if (typeof next === 'string') {
      setMessage(next)
      return
    }
    clearSelection()
    if (next.rows !== rows || next.columns !== columns) resetInputs(next)
    if (sameLayout(layout, next)) return
    const changes = [...history.slice(0, index + 1), next].slice(-41)
    setHistory(changes)
    setIndex(changes.length - 1)
  }

  function jump(next: number) {
    if (!history[next]) return
    clearSelection()
    resetInputs(history[next])
    setIndex(next)
  }

  function edit(row: number, col: number) {
    clearSelection()
    const seat = seats.get(cellKey(row, col))
    if (seat) setEditing(seat)
    else select({ top: row, bottom: row, left: col, right: col })
  }

  function select(area: Area) {
    clearSelection()
    setBrush('SELECT')
    setSelection(area)
  }

  function onArea(area: Area) {
    if (brush !== 'SELECT') apply(paint(layout, area, brush))
    else if (area.left === area.right && area.top === area.bottom) edit(area.top, area.left)
    else select(area)
  }

  function choose(tool: BrushTool) {
    if (selection && tool !== 'SELECT') {
      apply(paint(layout, selection, tool))
      return
    }
    clearSelection()
    setBrush(tool)
  }

  function changeSize() {
    const errors = []
    if (!isRoomDimension(Number(rowCount))) errors.push(roomFieldIssue(rowsId, 'rows'))
    if (!isRoomDimension(Number(colCount))) errors.push(roomFieldIssue(columnsId, 'columns'))
    if (errors.length) setFailure(invalidRoomFields(errors))
    else apply(resize(layout, Number(rowCount), Number(colCount)))
  }

  async function save() {
    if (busy || !dirty || room.operationalStatus === 'ACTIVE' || room.hasActiveShowtimes !== false) return
    if (pendingSize) {
      setFailure(invalidRoomFields([], 'Bấm Áp dụng kích thước trước khi lưu sơ đồ.'))
      return
    }
    const list = [...seats.values()].sort((a, b) => a.row - b.row || a.number - b.number)
    const existing = new Set(coupleIssues(original.seats, original.columns).map(({ key }) => key))
    const invalid = invalidLayout(gridId, list, duplicates, issues.filter(({ key }) => !existing.has(key)))
    if (invalid) {
      setFailure(invalid)
      return
    }
    setSaving(true)
    clearSelection()
    try {
      onSaved(await replaceRoomLayoutApi(room.id, {
        expectedVersion: room.version, rows, columns,
        seats: list.map((seat) => ({ ...seat, label: seat.label.trim() })),
      }))
    } catch (error) {
      setFailure(layoutWriteError(error, { rows: rowsId, columns: columnsId }, gridId, list))
    } finally {
      setSaving(false)
    }
  }

  function close() {
    if (busy) return
    if (dirty) setDiscard('close')
    else onClose()
  }

  function shortcuts(event: KeyboardEvent<HTMLDialogElement>) {
    if (!event.ctrlKey && !event.metaKey) return
    const key = event.key.toLowerCase()
    if (key === 's') {
      event.preventDefault()
      void save()
    } else if ((key === 'z' || key === 'y') && !(event.target instanceof HTMLInputElement) && !busy) {
      event.preventDefault()
      jump(index + (key === 'y' || event.shiftKey ? 1 : -1))
    }
  }

  return (
    <>
      <dialog ref={dialog} data-unsaved={dirty || undefined} aria-label={`Thiết kế sơ đồ ghế · ${room.name}`} onKeyDown={shortcuts}
        onCancel={(event) => {
          event.preventDefault()
          if (more) { setMore(false); moreButton.current?.focus() }
          else if (selection) clearSelection()
          else close()
        }}
        className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-house p-0 text-screen">
        <div className="flex h-full flex-col">
          <header className="flex items-center gap-1 border-b border-aisle bg-wall px-2 py-3 sm:gap-3 sm:px-5">
            <button className={iconButton} aria-label="Quay lại sơ đồ" title="Quay lại sơ đồ" onClick={close} disabled={busy}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M21 12H4m8-8-8 8 8 8" />
              </svg>
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-3">
                <h2 title={room.name} className="display-wide truncate font-bold sm:text-step-1">{room.name}</h2>
                <span className="hidden shrink-0 sm:inline-flex"><RoomStatus status={room.operationalStatus} /></span>
              </div>
              <p className="hidden text-caption text-dust sm:block">Thiết kế sơ đồ ghế · {room.format}</p>
            </div>
            <span className={`hidden text-caption md:inline ${dirty ? 'text-lamp' : 'text-dust'}`}>
              {dirty ? 'Chưa lưu thay đổi' : 'Đã lưu'}
            </span>
            <div className="flex sm:border-l sm:border-aisle sm:pl-3">
              {[false, true].map((redo) => {
                const name = redo ? 'Làm lại' : 'Hoàn tác'
                const target = index + (redo ? 1 : -1)
                return <button key={name} className={iconButton} aria-label={name}
                  title={redo ? 'Làm lại (Ctrl+Y)' : 'Hoàn tác (Ctrl+Z)'} disabled={busy || !history[target]} onClick={() => jump(target)}>
                  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
                    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={redo ? '-scale-x-100' : ''}>
                    <path d="M9 4 3 10l6 6M4 10h10a7 7 0 0 1 7 7v2" />
                  </svg>
                </button>
              })}
            </div>
            <Button id="admin-room-layout-save" size="sm" aria-label="Lưu sơ đồ ghế" title="Lưu sơ đồ ghế (Ctrl+S)"
              disabled={!dirty || loading} busy={saving} onClick={() => void save()}>
              <span>Lưu<span className="hidden sm:inline"> sơ đồ ghế</span></span>
            </Button>
          </header>
          <div inert={busy} className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-1 lg:overflow-hidden">
            <div className="flex min-h-0 min-w-0 flex-col gap-3 p-3 sm:p-5">
              {failure && (
                <div className="max-h-[24vh] shrink-0 space-y-2 overflow-auto">
                  <FormErrorSummary errors={failure.links} message={failure.message} />
                  {failure.code === 'VERSION_CONFLICT' && <Button variant="secondary" size="sm" onClick={() => setDiscard('reload')}>
                    Tải lại phòng mới nhất
                  </Button>}
                </div>
              )}
              <div className="flex h-[clamp(20rem,50dvh,34rem)] min-h-0 flex-col overflow-hidden rounded-panel border border-aisle bg-wall lg:h-auto lg:flex-1">
                <div ref={canvas} className="min-h-0 flex-1">
                  <RoomLayoutGrid id={gridId} roomName={room.name} rows={rows} columns={columns}
                    seats={seats} duplicates={duplicates} selected={null} feedback={null} cellErrors={failure?.seatIssues}
                    designer={{ zoom, fit, brush, selection, onArea, onEdit: edit, onSelect: select }} />
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 border-t border-aisle px-3 py-1.5 text-caption sm:justify-between sm:px-5">
                  <span className="hidden text-dust sm:inline">{rows} hàng × {columns} cột</span>
                  {controls}
                </div>
              </div>
              {message ? <p role="alert" className="text-caption text-lamp">{message}</p>
                : issues.length > 0 && <p className="text-caption text-lamp">{issues[0].message}</p>}
              {selection ? (
                <div className="flex items-center justify-between gap-2 text-caption text-lamp">
                  <p role="status">Đã chọn {(selection.right - selection.left + 1) * (selection.bottom - selection.top + 1)} ô. Chọn công cụ để áp dụng.</p>
                  <button className="shrink-0 font-semibold underline" onClick={clearSelection}>Bỏ chọn</button>
                </div>
              ) : <p className="hidden text-center text-caption text-dust lg:block">Bấm đúp để sửa ghế · Ctrl+Z hoàn tác · Ctrl+Y làm lại · Ctrl+S lưu</p>}
            </div>
            <aside className="space-y-4 border-aisle bg-wall p-4 lg:overflow-y-auto lg:border-l lg:p-5">
              <section>
                <div className="relative mb-3 flex items-center justify-between">
                  <h3 className="font-bold">Công cụ</h3>
                  <div onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMore(false) }}>
                    <button ref={moreButton} id="admin-room-more" aria-expanded={more} aria-label="Thao tác khác" title="Thao tác khác"
                      className="rounded-control border border-seat-line px-3 py-1 text-caption hover:border-lamp" onClick={() => setMore(!more)}>•••</button>
                    {more && (
                      <div className="absolute right-0 top-full z-20 mt-1 w-60 rounded-control border border-seat-line bg-house p-1 shadow-xl"
                        onClick={() => { setMore(false); moreButton.current?.focus() }}>
                        <button id="admin-room-edit-info" className={menuItem} onClick={onEditInfo}>Sửa thông tin phòng</button>
                        <button id="admin-room-layout-fill" className={menuItem} onClick={() => apply(paint(layout, allCells(layout), 'FILL'))}>Điền ghế vào ô trống</button>
                        <button id="admin-room-layout-relabel" className={menuItem} onClick={() => apply(relabel(layout))}>Đánh số lại theo hàng</button>
                        <button className={menuItem} onClick={() => apply(paint(layout, allCells(layout), 'REGULAR'))}>Đặt toàn bộ thành ghế thường</button>
                        <button className={menuItem} onClick={() => { resetInputs(original); apply(original) }}>Khôi phục sơ đồ đã lưu</button>
                      </div>
                    )}
                  </div>
                </div>
                <RoomLayoutTools brush={brush} onChange={choose} />
              </section>
              <section className="space-y-3 border-t border-aisle pt-4">
                <h3 className="font-bold">Kích thước</h3>
                <div className="grid grid-cols-2 gap-3 text-caption">
                  <Field id={rowsId} label="Số hàng" error={failure?.fieldErrors[rowsId]}>
                    <RoomDimensionInput name="rowCount" value={rowCount} onValueChange={setRowCount} />
                  </Field>
                  <Field id={columnsId} label="Số cột" error={failure?.fieldErrors[columnsId]}>
                    <RoomDimensionInput name="columnCount" value={colCount} onValueChange={setColCount} />
                  </Field>
                </div>
                {Number(rowCount) < rows || Number(colCount) < columns ? (
                  <p className="text-caption text-lamp">Thu nhỏ sẽ bỏ các ghế nằm ngoài lưới mới.</p>
                ) : null}
                <Button id="admin-room-layout-apply-size" variant="secondary" size="sm" className="w-full"
                  disabled={!pendingSize} onClick={changeSize}>Áp dụng kích thước</Button>
              </section>
              <section className="space-y-3 border-t border-aisle pt-4">
                <h3 className="flex justify-between font-bold">Tổng số ghế <span className="tabular">{seats.size}</span></h3>
                <dl className="space-y-2 text-caption">
                  {Object.entries({ 'Ghế thường': counts.REGULAR, 'Ghế VIP': counts.VIP, 'Ghế đôi': counts.SWEETBOX,
                    'Tạm ngưng': counts.paused, 'Ô lối đi': counts.aisles }).map(([label, value]) => (
                    <div key={label} className="flex justify-between">
                      <dt className="text-dust">{label}</dt><dd className="tabular font-semibold">{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            </aside>
          </div>
        </div>
      </dialog>
      {editing && <SeatProperties seat={editing} layout={layout} onClose={() => setEditing(undefined)}
        onApply={(next) => { apply(next); setEditing(undefined) }} />}
      <ConfirmDialog open={!!discard} title="Bỏ thay đổi sơ đồ?" description="Các thay đổi chưa lưu của phòng này sẽ bị mất."
        confirmLabel="Bỏ thay đổi" confirmVariant="danger" onCancel={() => setDiscard(undefined)}
        onConfirm={() => {
          setDiscard(undefined)
          if (discard === 'reload') onReload()
          else onClose()
        }} />
    </>
  )
}
