import { useId, useLayoutEffect, useRef, useState } from 'react'
import { replaceRoomLayoutApi, updateRoomApi } from '../../api/adminRooms'
import { cellKey, coveringSeat } from '../../components/admin/room-layout/roomLayoutGeometry'
import { isRoomDimension, reservedSeatError, roomWriteError } from '../../components/admin/room-layout/roomLayoutErrors'
import { SeatTypeIcon } from '../../components/admin/SeatTypeIcon'
import RoomLayoutGrid, { RoomLayoutLegend } from '../../components/admin/room-layout/RoomLayoutGrid'
import { SEAT_TYPE_LABEL } from '../../components/seat-map/seatVisual'
import { Button, ConfirmDialog, FormDialog, Notice } from '../../components/ui'
import type { AdminRoom, SeatConfig } from '../../types/api'
import { CatalogueIcon } from './CatalogueControls'
import { RoomStatus } from './RoomCatalogue'

export function NewRoomPreview({ rows, columns }: { rows: number; columns: number }) {
  const pattern = useId()
  if (!isRoomDimension(rows) || !isRoomDimension(columns)) {
    return <p className="text-caption text-dust">Nhập số hàng và cột từ 1 đến 100 để xem trước.</p>
  }
  return (
    <div className="rounded-control border border-aisle bg-house px-4 py-3">
      <div className="flex items-center justify-between text-sm">
        <span className="font-semibold">Sơ đồ dự kiến</span>
        <output className="font-semibold tabular-nums text-lamp">{rows * columns} ghế thường</output>
      </div>
      <div className="mx-auto mt-3 mb-2 w-1/2 rounded-[50%] border-t border-seat-line pt-1 text-center text-xs text-dust">Màn hình</div>
      <svg aria-hidden="true" className="mx-auto max-h-36 max-w-full text-dust"
        width={columns * 22} height={rows * 18} viewBox={`0 0 ${columns * 22} ${rows * 18}`}>
        <defs>
          <pattern id={pattern} width="22" height="18" patternUnits="userSpaceOnUse">
            <SeatTypeIcon seatType="REGULAR" size={18} />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${pattern})`} />
      </svg>
    </div>
  )
}

interface PreviewProps {
  ids: string[]
  onNavigate: (id: string) => void
  onClose: () => void
  loading: boolean
  feedback: { tone: 'success' | 'error'; title: string; message: string } | null
  room: AdminRoom
  seats: ReadonlyMap<string, SeatConfig>
  onDesign: () => void
  onReload: () => void
  onSaved: (room: AdminRoom) => void
}

export function RoomPreview({ room, seats, onDesign, onReload, onSaved, ids, onNavigate, onClose, loading, feedback }: PreviewProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const index = ids.indexOf(room.id)
  useLayoutEffect(() => {
    const element = dialog.current!
    const root = document.documentElement
    const overflow = root.style.overflow
    root.style.overflow = 'hidden'
    element.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => {
      element.close()
      root.style.overflow = overflow
    }
  }, [])

  const [confirm, setConfirm] = useState(false)
  const [seat, setSeat] = useState<SeatConfig | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const active = room.operationalStatus === 'ACTIVE'
  const draft = room.operationalStatus === 'DRAFT'
  const unknown = typeof room.hasActiveShowtimes !== 'boolean'
  const locked = unknown || room.hasActiveShowtimes
  const available = room.seats.filter((s) => s.operationalStatus === 'ACTIVE').length
  const transition = active ? 'Chuyển sang bảo trì' : draft ? 'Kích hoạt phòng' : 'Mở lại phòng'
  const paused = seat?.operationalStatus === 'OUT_OF_SERVICE'
  const lastSeat = !paused && available === 1
  const seatLocked = !active || unknown || lastSeat

  async function save(target?: SeatConfig) {
    setBusy(true)
    setError(undefined)
    try {
      const updated = target
        ? await replaceRoomLayoutApi(room.id, {
            expectedVersion: room.version, rows: room.rows, columns: room.columns,
            seats: room.seats.map((s) => s.id === target.id
              ? { ...s, operationalStatus: target.operationalStatus === 'ACTIVE' ? 'OUT_OF_SERVICE' : 'ACTIVE' }
              : s),
          })
        : await updateRoomApi(room.id, {
            expectedVersion: room.version, operationalStatus: active ? 'MAINTENANCE' : 'ACTIVE',
          })
      onSaved(updated)
    } catch (err) {
      setError((target && reservedSeatError(err, target)) ?? roomWriteError(err, {}).message)
    } finally {
      setBusy(false)
      setConfirm(false)
      setSeat(null)
    }
  }

  return (
    <>
      <dialog ref={dialog} aria-labelledby="room-preview-heading"
        className="m-auto w-[calc(100%-1rem)] max-w-[68rem] overflow-hidden rounded-panel border border-aisle bg-wall text-screen shadow-float inset-shadow-edge backdrop:bg-house/80 sm:w-[calc(100%-3rem)]"
        onCancel={(event) => {
          event.preventDefault()
          if (!busy && !loading) onClose()
        }}>
        <div className="flex max-h-[min(92dvh,calc(100dvh-2.5rem))] flex-col">
          <header className="flex shrink-0 items-start justify-between gap-2 border-b border-aisle px-4 py-3 sm:px-6 sm:py-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2 id="room-preview-heading" ref={heading} tabIndex={-1} title={room.name}
                  className="display-wide truncate font-bold outline-none sm:text-step-1">{room.name}</h2>
                <RoomStatus status={room.operationalStatus} />
              </div>
              <p className="mt-1 text-caption text-dust">
                {room.format} · {room.rows} hàng × {room.columns} cột · {room.seats.length} ghế
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              {ids.length > 1 && (
                <>
                  <button aria-label="Phòng trước" title="Phòng trước" disabled={loading || index <= 0}
                    onClick={() => onNavigate(ids[index - 1])}
                    className="grid size-9 place-items-center rounded-control border border-seat-line hover:border-lamp disabled:opacity-40">
                    <CatalogueIcon name="prev" />
                  </button>
                  <span className="text-caption tabular-nums text-dust">{index + 1}/{ids.length}</span>
                  <button aria-label="Phòng tiếp theo" title="Phòng tiếp theo" disabled={loading || index >= ids.length - 1}
                    onClick={() => onNavigate(ids[index + 1])}
                    className="grid size-9 place-items-center rounded-control border border-seat-line hover:border-lamp disabled:opacity-40">
                    <CatalogueIcon name="next" />
                  </button>
                </>
              )}
              <button aria-label="Đóng sơ đồ" disabled={loading} onClick={onClose}
                className="grid size-9 place-items-center rounded-control text-2xl text-dust hover:text-screen">×</button>
            </div>
          </header>
          <div aria-busy={loading} inert={loading} className="min-h-0 space-y-3 overflow-y-auto px-4 py-3 sm:px-6">
            {feedback && <Notice tone={feedback.tone} title={feedback.title}>{feedback.message}</Notice>}
            <p className={`text-caption ${locked || !available ? 'text-lamp' : 'text-dust'}`}>
              {unknown ? 'Chưa kiểm tra được lịch chiếu. Kiểm tra lại trước khi chỉnh sửa.'
                : locked ? 'Phòng còn lịch chiếu nên chưa thể bảo trì hoặc đổi bố cục. Vẫn có thể chọn một ghế để tạm ngưng, nếu chưa có khách giữ hoặc mua.'
                : !available ? 'Cần ít nhất một ghế hoạt động trước khi mở phòng.'
                : active ? 'Chọn ghế để xem thông tin hoặc tạm ngưng phục vụ. Chuyển phòng sang bảo trì để thay đổi bố cục.'
                : 'Kiểm tra sơ đồ trước khi mở phòng. Chỉ phòng đang hoạt động mới được xếp lịch chiếu.'}
            </p>
            {error && <Notice className="mt-3" tone="error" title="Chưa thể cập nhật phòng"
              action={<Button variant="secondary" size="sm" onClick={() => { setError(undefined); onReload() }}>Tải lại phòng</Button>}>{error}</Notice>}
            <RoomLayoutGrid preview id="admin-room-preview" roomName={room.name} rows={room.rows} columns={room.columns}
              seats={seats} duplicates={new Set()} selected={seat ? cellKey(seat.row, seat.number) : null} feedback={null}
              onPaint={(row, col) => setSeat(seats.get(cellKey(row, col)) ?? coveringSeat(seats, row, col) ?? null)} />
            <div className="border-t border-aisle pt-3"><RoomLayoutLegend seats={room.seats} /></div>
          </div>
          <footer inert={loading} className="flex shrink-0 items-center justify-between gap-2 border-t border-aisle px-3 py-3 sm:px-6">
            <Button variant="ghost" size="sm" onClick={onClose}>Đóng</Button>
            <div className="flex flex-wrap justify-end gap-2">
              {(!active || locked) && (
                <Button size="sm" variant="secondary" onClick={locked ? onReload : onDesign} id={locked ? 'admin-room-check' : 'admin-room-design'}>
                  {locked ? 'Kiểm tra lại lịch' : 'Chỉnh sửa sơ đồ'}
                </Button>
              )}
              <Button size="sm" variant={active ? 'secondary' : 'primary'} id="admin-room-transition"
                disabled={locked || (!active && available === 0)} onClick={() => setConfirm(true)}>
                {transition}
              </Button>
            </div>
          </footer>
        </div>
      </dialog>
      <ConfirmDialog open={confirm} title={`${transition}?`} busy={busy}
        description={active
          ? `${room.name} sẽ ngừng nhận suất chiếu mới. Bạn có thể thay đổi sơ đồ và định dạng trong thời gian bảo trì.`
          : `${room.name} sẽ mở cho xếp lịch với ${available} ghế hoạt động. Cấu trúc sơ đồ sẽ được khóa.`}
        confirmId="admin-room-transition-confirm" confirmLabel={transition}
        onCancel={() => setConfirm(false)} onConfirm={() => void save()} />
      {seat && (
        <FormDialog title={`Ghế ${seat.label}`} readOnly={seatLocked} busy={busy} onClose={() => setSeat(null)}
          submitLabel={paused ? 'Mở lại ghế' : 'Tạm ngưng ghế'}
          onSubmit={seatLocked ? undefined : (event) => { event.preventDefault(); void save(seat) }}>
          <p>{room.name} · {SEAT_TYPE_LABEL[seat.type]} · {paused ? 'Tạm ngưng' : 'Đang hoạt động'}</p>
          <p className="text-sm text-dust">
            {unknown ? 'Chưa kiểm tra được lịch chiếu.'
              : !active ? 'Chọn Chỉnh sửa sơ đồ để thay đổi ghế trong phòng này.'
              : lastSeat ? 'Đây là ghế hoạt động cuối cùng. Hãy chuyển phòng sang bảo trì trước.'
              : paused ? 'Ghế sẽ được bán lại ở mọi suất chưa bắt đầu.' : 'Ghế sẽ ngừng bán ở mọi suất chưa bắt đầu cho đến khi được mở lại.'}
          </p>
        </FormDialog>
      )}
    </>
  )
}
