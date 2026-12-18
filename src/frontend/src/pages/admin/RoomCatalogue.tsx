import { useMemo, useState } from 'react'
import { Button, EmptyState } from '../../components/ui'
import type { AdminRoom, RoomOperationalStatus, ScreenFormat } from '../../types/api'
import { CatalogueIcon, CatalogueToolbar } from './CatalogueControls'

const states = {
  DRAFT: { label: 'Đang thiết kế', color: 'text-dust' },
  ACTIVE: { label: 'Hoạt động', color: 'text-moss' },
  MAINTENANCE: { label: 'Bảo trì', color: 'text-lamp' },
}

export function RoomStatus({ status }: { status: RoomOperationalStatus }) {
  const state = states[status]
  return (
    <span className={`inline-flex items-center gap-1.5 text-caption ${state.color}`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {state.label}
    </span>
  )
}

interface RoomCatalogueProps {
  rooms: AdminRoom[]
  formats: ScreenFormat[]
  activeId?: string
  loadingId: string | null
  saving: boolean
  onEdit: (room: AdminRoom) => void
  onLayout: (id: string, ids: string[], trigger: HTMLButtonElement) => void
}

export function RoomCatalogue({ rooms, formats, activeId, loadingId, saving, onEdit, onLayout }: RoomCatalogueProps) {
  const [query, setQuery] = useState('')
  const [format, setFormat] = useState('')
  const [status, setStatus] = useState<RoomOperationalStatus | 'ALL'>('ALL')

  // Aisles occupy grid cells but are not seats. Room and seat availability are independent.
  const rows = useMemo(() => rooms.map((room) => ({
    room,
    paused: room.seats.filter((seat) => seat.operationalStatus === 'OUT_OF_SERVICE').length,
  })).sort((a, b) => a.room.name.localeCompare(b.room.name, 'vi', { numeric: true })), [rooms])
  const total = rows.reduce((sum, { room }) => sum + room.seats.length, 0)
  const available = rows.reduce((sum, { room, paused }) =>
    sum + (room.operationalStatus === 'ACTIVE' ? room.seats.length - paused : 0), 0)
  const outOfService = rows.reduce((sum, { paused }) => sum + paused, 0)
  const term = query.trim().toLocaleLowerCase('vi')
  const matches = rows.filter(({ room }) =>
    (!format || room.format === format) && room.name.toLocaleLowerCase('vi').includes(term))
  const filtered = matches.filter(({ room }) => status === 'ALL' || room.operationalStatus === status)

  function reset() {
    setQuery('')
    setFormat('')
    setStatus('ALL')
  }

  return (
    <>
      <div className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums text-dust" aria-label="Thống kê ghế">
        <span><strong className="text-screen">{total}</strong> ghế</span>
        <span className="border-l border-seat-line pl-3"><strong className="text-screen">{available}</strong> ghế khả dụng trong phòng hoạt động</span>
        {outOfService > 0 && (
          <span className="inline-flex items-center gap-1 text-lamp">
            <CatalogueIcon name="warning" /> {outOfService} ghế tạm ngưng
          </span>
        )}
      </div>
      <CatalogueToolbar<RoomOperationalStatus | 'ALL'> prefix="admin-rooms" status={status} onStatus={setStatus}
        statuses={[
          { value: 'ALL', label: 'Tất cả', total: matches.length },
          ...(['ACTIVE', 'DRAFT', 'MAINTENANCE'] as const).map((value) => ({
            value, label: states[value].label, total: matches.filter(({ room }) => room.operationalStatus === value).length,
          })),
        ]}
        query={query} searchTerm="tên phòng" onQuery={setQuery}
        filter={{ name: 'format', label: 'Định dạng', options: formats, value: format, onChange: setFormat }}
      />
      {!filtered.length ? (
        <EmptyState illustration="search" title="Không tìm thấy phòng chiếu" description="Thử tên phòng, định dạng hoặc trạng thái khác."
          action={<Button variant="secondary" onClick={reset}>Xoá bộ lọc</Button>} />
      ) : (
        <div className="rounded-panel border border-aisle bg-wall">
          <table className="w-full border-collapse text-left text-sm max-lg:block">
            <caption className="sr-only">Danh sách phòng chiếu của rạp</caption>
            <thead className="text-caption whitespace-nowrap text-dust max-lg:sr-only">
              <tr className="border-b border-aisle [&>th]:px-3 [&>th]:py-3">
                <th scope="col">Phòng chiếu</th>
                <th scope="col">Định dạng</th>
                <th scope="col">Hàng × Cột</th>
                <th scope="col">Ghế khả dụng</th>
                <th scope="col" className="text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-aisle max-lg:block">
              {filtered.map(({ room, paused }) => {
                const editing = activeId === room.id
                return (
                  <tr key={room.id} data-row-key={room.name.trim()}
                    className={`max-lg:grid max-lg:grid-cols-2 max-lg:items-center max-lg:gap-3 max-lg:p-3 lg:[&>td]:px-3 lg:[&>td]:py-3 ${editing ? 'bg-lamp/5' : 'hover:bg-house/40'}`}>
                    <td className="max-lg:col-span-2 max-lg:col-start-1 max-lg:row-start-1 max-lg:pr-16 lg:w-[30%]">
                      <p className="wrap-anywhere font-semibold text-screen">{room.name}</p>
                      <RoomStatus status={room.operationalStatus} />
                    </td>
                    <td className="max-lg:col-start-2 max-lg:row-start-1 max-lg:justify-self-end">
                      <span className="rounded bg-aisle px-1.5 py-0.5 text-xs font-semibold text-screen">{room.format}</span>
                    </td>
                    <td className="tabular-nums">
                      <span className="block text-caption text-dust lg:hidden">Hàng × Cột</span>
                      {room.rows} × {room.columns}
                    </td>
                    <td className="tabular-nums">
                      <span className="block text-caption text-dust lg:hidden">Ghế khả dụng</span>
                      <span className="font-semibold">{room.operationalStatus === 'ACTIVE' ? room.seats.length - paused : 0}</span>
                      <span className="text-dust"> / {room.seats.length}</span>
                      {paused > 0 && (
                        <span className="mt-0.5 flex items-center gap-1 text-caption text-lamp">
                          <CatalogueIcon name="warning" /> {paused} tạm ngưng
                        </span>
                      )}
                    </td>
                    <td className="max-lg:col-span-2">
                      <div className="flex items-center justify-end gap-2 max-lg:justify-between">
                        <button type="button" data-row-action="edit-info" title="Sửa thông tin" aria-label={`Sửa thông tin ${room.name}`}
                          className="inline-flex min-h-9 min-w-9 items-center justify-center gap-1.5 rounded-control text-caption font-semibold text-screen hover:bg-aisle hover:text-lamp disabled:opacity-50"
                          disabled={saving || loadingId !== null} onClick={() => onEdit(room)}>
                          <CatalogueIcon name="edit" /><span className="lg:hidden">Sửa thông tin</span>
                        </button>
                        <Button variant={editing ? 'primary' : 'secondary'} size="sm" data-row-action="edit"
                          disabled={saving || loadingId !== null} busy={loadingId === room.id} busyLabel="Đang mở…"
                          aria-label={`Sơ đồ ghế ${room.name}`} aria-haspopup="dialog"
                          onClick={(event) => onLayout(room.id, filtered.map((item) => item.room.id), event.currentTarget)}>
                          <CatalogueIcon name="seats" /> Sơ đồ ghế
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {(query || format || status !== 'ALL') && (
            <div className="flex items-center justify-between border-t border-aisle px-3 py-1 text-caption text-dust">
              <span aria-live="polite">{filtered.length} / {rooms.length} phòng chiếu</span>
              <button type="button" onClick={reset} className="py-2 text-lamp">Xoá bộ lọc</button>
            </div>
          )}
        </div>
      )}
    </>
  )
}
