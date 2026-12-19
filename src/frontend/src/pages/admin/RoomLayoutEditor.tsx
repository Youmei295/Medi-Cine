import RoomDimensionInput from '../../components/admin/room-layout/RoomDimensionInput'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  createRoomApi,
  getAdminRoomApi,
  listAdminRoomsApi,
  updateRoomApi,
} from '../../api/adminRooms'
import { collectPages } from '../../api/adminPromotions'
import { CatalogueHeader } from './CatalogueControls'
import { RoomPreview, NewRoomPreview } from './RoomPreview'
import { RoomCatalogue } from './RoomCatalogue'
import RoomDesigner from './RoomDesigner'
import { cellKey } from '../../components/admin/room-layout/roomLayoutGeometry'
import {
  invalidRoomFields,
  isRoomDimension,
  roomFieldIssue,
  roomReadError,
  roomWriteError,
  type RoomFormFailure,
} from '../../components/admin/room-layout/roomLayoutErrors'
import { FormErrorSummary } from '../../components/ui/StateViews'
import {
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingSkeleton,
  Notice,
  FormDialog,
  Select,
} from '../../components/ui'
import { useCreateShortcut } from '../../hooks/useCreateShortcut'
import { usePageTitle } from '../../lib/pageTitle'
import type {
  AdminRoom,
  ScreenFormat,
  SeatConfig,
} from '../../types/api'

const FORMATS: ScreenFormat[] = ['2D', '3D', 'IMAX']

function buildSeatMap(seats: SeatConfig[]): Map<string, SeatConfig> {
  const map = new Map<string, SeatConfig>()
  for (const s of seats) {
    map.set(cellKey(s.row, s.number), { ...s })
  }
  return map
}

/**
 * UC08 room management and seat layout editor (/admin/rooms).
 */
export default function RoomLayoutEditor() {
  usePageTitle('Quản lý phòng chiếu và sơ đồ ghế')

  const [attempt, setAttempt] = useState(0)
  const [listState, setListState] = useState<{
    attempt: number
    status: 'ready' | 'error'
    items: AdminRoom[]
    errorMessage?: string
  } | null>(null)

  // Create room form state
  const [showCreate, setShowCreate] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createFormat, setCreateFormat] = useState<ScreenFormat>('2D')
  const [createRows, setCreateRows] = useState('6')
  const [createCols, setCreateCols] = useState('10')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<RoomFormFailure | null>(null)

  // Feedback banner
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; title: string; message: string } | null>(null)

  // Active room being edited (fetched fresh via getAdminRoom)
  const [loadingRoomId, setLoadingRoomId] = useState<string | null>(null)
  const [designing, setDesigning] = useState(false)
  const [activeRoom, setActiveRoom] = useState<AdminRoom | null>(null)

  // Metadata edit state
  const [editingRoom, setEditingRoom] = useState<AdminRoom | null>(null)
  const [metaName, setMetaName] = useState('')
  const [metaFormat, setMetaFormat] = useState<ScreenFormat>('2D')
  const [savingMeta, setSavingMeta] = useState(false)
  const [metaError, setMetaError] = useState<RoomFormFailure | null>(null)

  const seatGrid = useMemo(() => buildSeatMap(activeRoom?.seats ?? []), [activeRoom])

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    collectPages((cursor) => listAdminRoomsApi({ cursor, limit: 100 }, controller.signal))
      .then((items) => {
        if (!alive) return
        setListState({
          attempt,
          status: 'ready',
          items,
        })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setListState({
          attempt,
          status: 'error',
          items: [],
          errorMessage: roomReadError(err, 'Danh sách phòng chiếu chưa sẵn sàng'),
        })
      })
    return () => {
      alive = false
      controller.abort()
    }
  }, [attempt])

  const currentList = listState?.attempt === attempt ? listState : null
  const isLoading = currentList === null
  const isError = currentList?.status === 'error'
  const rooms = useMemo(() => (currentList?.status === 'ready' ? currentList.items : []), [currentList])

  const upsertRoom = useCallback((saved: AdminRoom) => {
    setListState((prev) => {
      if (!prev || prev.status !== 'ready') return prev
      const exists = prev.items.some((r) => r.id === saved.id)
      return {
        ...prev,
        items: exists ? prev.items.map((r) => (r.id === saved.id ? saved : r)) : [saved, ...prev.items],
      }
    })
  }, [])

  const editRoom = useCallback((room: AdminRoom) => {
    setEditingRoom(room)
    setMetaName(room.name)
    setMetaFormat(room.format)
    setMetaError(null)
  }, [])

  function startCreate() {
    setCreateName('')
    setCreateFormat('2D')
    setCreateRows('6')
    setCreateCols('10')
    setCreateError(null)
    setShowCreate(true)
  }
  useCreateShortcut(true, startCreate)

  const openRoom = useCallback(
    async (roomId: string) => {
      setFeedback(null)
      setLoadingRoomId(roomId)
      try {
        const fresh = await getAdminRoomApi(roomId)
        upsertRoom(fresh)
        setActiveRoom(fresh)
        setDesigning(false)
      } catch (err: unknown) {
        setFeedback({
          tone: 'error',
          title: 'Không tải được chi tiết phòng chiếu',
          message: roomReadError(err, 'Chi tiết phòng chiếu chưa sẵn sàng'),
        })
      } finally {
        setLoadingRoomId(null)
      }
    },
    [upsertRoom],
  )

  const reloadList = () => setAttempt((n) => n + 1)
  const layoutTrigger = useRef<HTMLButtonElement | null>(null)
  const [previewIds, setPreviewIds] = useState<string[]>([])
  const activeId = activeRoom?.id

  function showLayout(id: string, ids: string[], trigger: HTMLButtonElement) {
    layoutTrigger.current = trigger
    setPreviewIds(ids)
    void openRoom(id)
  }

  function closePreview() {
    setActiveRoom(null)
    requestAnimationFrame(() => {
      const trigger = layoutTrigger.current
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      else document.getElementById('admin-room-create')?.focus({ preventScroll: true })
    })
  }

  const handleCreateRoom = async (e: FormEvent) => {
    e.preventDefault()
    setCreateError(null)

    const name = createName.trim()
    const rows = Number(createRows)
    const columns = Number(createCols)
    const issues = []
    if (!name || name.length > 100) issues.push(roomFieldIssue(createNameId, 'name'))
    if (!isRoomDimension(rows)) issues.push(roomFieldIssue(createRowsId, 'rows'))
    if (!isRoomDimension(columns)) issues.push(roomFieldIssue(createColsId, 'columns'))
    if (issues.length) {
      setCreateError(invalidRoomFields(issues))
      return
    }

    setCreating(true)
    try {
      const created = await createRoomApi({ name, format: createFormat, rows, columns })
      upsertRoom(created)
      layoutTrigger.current = null
      setPreviewIds([created.id])
      setActiveRoom(created)
      setDesigning(true)
      setShowCreate(false)
      setCreateName('')
      setFeedback({
        tone: 'success',
        title: `Đã tạo phòng chiếu “${created.name}”`,
        message: `Hệ thống đã khởi tạo ${created.seats.length} ghế thường (${created.rows} × ${created.columns}). Lưu sơ đồ rồi kích hoạt phòng để xếp lịch chiếu.`,
      })
    } catch (err: unknown) {
      setCreateError(roomWriteError(err, { name: createNameId, format: createFormatId, rows: createRowsId, columns: createColsId }))
    } finally {
      setCreating(false)
    }
  }

  const handleSaveMeta = async (e: FormEvent) => {
    e.preventDefault()
    if (!editingRoom) return
    const name = metaName.trim()
    if (!name || name.length > 100) {
      setMetaError(invalidRoomFields([roomFieldIssue(metaNameId, 'name')]))
      return
    }

    setSavingMeta(true)
    setMetaError(null)
    try {
      const updated = await updateRoomApi(editingRoom.id, {
        expectedVersion: editingRoom.version,
        name,
        format: metaFormat,
      })
      upsertRoom(updated)
      // Keep the seat draft and its version guard intact when editing metadata.
      if (activeRoom?.id === updated.id && activeRoom.version === editingRoom.version) setActiveRoom(updated)
      setEditingRoom(null)
      setFeedback({
        tone: 'success',
        title: `Đã cập nhật phòng “${updated.name}”`,
        message: 'Thông tin phòng đã được lưu.',
      })
    } catch (err: unknown) {
      setMetaError(roomWriteError(err, { name: metaNameId, format: metaFormatId }))
    } finally {
      setSavingMeta(false)
    }
  }

  const createNameId = 'admin-room-create-name'
  const createFormatId = 'admin-room-create-format'
  const createRowsId = 'admin-room-create-rows'
  const createColsId = 'admin-room-create-columns'
  const metaNameId = 'admin-room-name'
  const metaFormatId = 'admin-room-format'
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <CatalogueHeader title="Quản lý phòng chiếu" shortTitle="Phòng chiếu"
        count={currentList?.status === 'ready' ? rooms.length : undefined} unit="phòng chiếu"
        loading={isLoading} onRefresh={reloadList} createId="admin-room-create"
        createLabel="Thêm phòng chiếu" onCreate={startCreate} createDisabled={loadingRoomId !== null} />

      {feedback && (
        <Notice tone={feedback.tone} title={feedback.title}>
          {feedback.message}
        </Notice>
      )}

      {showCreate && (
        <FormDialog title="Thêm phòng chiếu" busy={creating} onClose={() => setShowCreate(false)}
          cancelId="admin-room-create-cancel" submitId="admin-room-create-save"
          submitLabel="Tạo bản thiết kế" onSubmit={handleCreateRoom}>
          <p className="mt-1 text-caption text-dust">
            Phòng mới ở trạng thái thiết kế. Bạn có thể bố trí lối đi và loại ghế trước khi kích hoạt.
          </p>

          <div className="grid gap-5">
            {createError && <FormErrorSummary errors={createError.links} message={createError.message} />}
            <div className="grid gap-5 md:grid-cols-2">
              <div>
                <Field id={createNameId} label="Tên phòng chiếu" required error={createError?.fieldErrors[createNameId]}>
                  <Input name="name"
                    value={createName}
                    maxLength={100}
                    placeholder="Ví dụ: Phòng 3 IMAX"
                    onChange={(e) => setCreateName(e.target.value)}
                  />
                </Field>
              </div>
              <Field id={createFormatId} label="Định dạng" required error={createError?.fieldErrors[createFormatId]}>
                <Select name="format"
                  value={createFormat}
                  onChange={(e) => setCreateFormat(e.target.value as ScreenFormat)}
                >
                  {FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-5 md:col-span-2">
                <Field id={createRowsId} label="Số hàng" required error={createError?.fieldErrors[createRowsId]}>
                  <RoomDimensionInput name="rowCount" value={createRows} onValueChange={setCreateRows} />
                </Field>
                <Field id={createColsId} label="Số cột" required error={createError?.fieldErrors[createColsId]}>
                  <RoomDimensionInput name="columnCount" value={createCols} onValueChange={setCreateCols} />
                </Field>
              </div>
            </div>
            <NewRoomPreview rows={Number(createRows)} columns={Number(createCols)} />
          </div>
        </FormDialog>
      )}

      {isLoading ? (
        <LoadingSkeleton rows={4} label="Đang tải danh sách phòng chiếu" />
      ) : isError ? (
        <ErrorState
          title="Không tải được danh sách phòng chiếu"
          description={currentList.errorMessage ?? 'Không thể kết nối máy chủ.'}
          onRetry={reloadList}
        />
      ) : rooms.length === 0 ? (
        <EmptyState illustration="seats"
          title="Chưa có phòng chiếu nào"
          description="Tạo phòng chiếu đầu tiên để bắt đầu thiết kế sơ đồ ghế và xếp lịch chiếu."
          action={<Button id="admin-room-create-empty" onClick={startCreate}>Thêm phòng chiếu mới</Button>}
        />
      ) : (
        <RoomCatalogue rooms={rooms} formats={FORMATS} activeId={activeId}
          saving={designing} loadingId={loadingRoomId} onEdit={editRoom} onLayout={showLayout} />
      )}

      {editingRoom && (
        <FormDialog title={`Thông tin phòng ${editingRoom.name}`} busy={savingMeta || loadingRoomId !== null}
          onClose={() => setEditingRoom(null)} onSubmit={handleSaveMeta}
          submitId="admin-room-save" submitLabel="Lưu thông tin phòng">
          {metaError && (
            <div className="space-y-3">
              <FormErrorSummary errors={metaError.links} message={metaError.message} />
              {metaError.code === 'VERSION_CONFLICT' && (
                <Button variant="secondary" size="sm" busy={loadingRoomId === editingRoom.id}
                  onClick={async () => {
                    setLoadingRoomId(editingRoom.id)
                    try {
                      const fresh = await getAdminRoomApi(editingRoom.id)
                      upsertRoom(fresh)
                      editRoom(fresh)
                    } catch (err) {
                      setMetaError({ ...metaError, message: roomReadError(err, 'Không tải được thông tin phòng') })
                    } finally {
                      setLoadingRoomId(null)
                    }
                  }}>
                  Tải lại phòng mới nhất
                </Button>
              )}
            </div>
          )}
          <div className="grid gap-5 sm:grid-cols-2">
            <Field id={metaNameId} label="Tên phòng chiếu" required error={metaError?.fieldErrors[metaNameId]}>
              <Input name="name"
                value={metaName}
                maxLength={100}
                onChange={(e) => setMetaName(e.target.value)}
              />
            </Field>
            <Field id={metaFormatId} label="Định dạng chiếu" required error={metaError?.fieldErrors[metaFormatId]}>
              <Select name="format" disabled={editingRoom.operationalStatus === 'ACTIVE' || editingRoom.hasActiveShowtimes !== false}
                value={metaFormat}
                onChange={(e) => setMetaFormat(e.target.value as ScreenFormat)}
              >
                {FORMATS.map((fmt) => (
                  <option key={fmt} value={fmt}>
                    {fmt}
                  </option>
                ))}
              </Select>
            </Field>
            {editingRoom.operationalStatus === 'ACTIVE' && (
              <p className="text-caption text-dust sm:col-span-2">Chuyển phòng sang bảo trì để thay đổi định dạng chiếu.</p>
            )}
          </div>
        </FormDialog>
      )}

      {activeRoom && (designing && activeRoom.operationalStatus !== 'ACTIVE' && activeRoom.hasActiveShowtimes === false ? (
        <RoomDesigner key={activeRoom.id} room={activeRoom}
          onClose={() => setDesigning(false)} onEditInfo={() => editRoom(activeRoom)}
          onReload={() => void openRoom(activeRoom.id)} loading={loadingRoomId !== null}
          onSaved={(updated) => {
            upsertRoom(updated)
            setActiveRoom(updated)
            setDesigning(false)
            setFeedback({
              tone: 'success',
              title: `Đã lưu sơ đồ ghế phòng “${updated.name}”`,
              message: `${updated.seats.length} ghế trong sơ đồ ${updated.rows} hàng × ${updated.columns} cột.`,
            })
          }} />
      ) : (
        <RoomPreview key={activeRoom.id} room={activeRoom} seats={seatGrid} onDesign={() => setDesigning(true)}
          ids={previewIds} onNavigate={openRoom} onClose={closePreview} loading={loadingRoomId !== null}
          feedback={feedback} onReload={() => void openRoom(activeRoom.id)} onSaved={(updated) => {
            upsertRoom(updated)
            setActiveRoom(updated)
            setFeedback(null)
          }} />
      ))}
    </div>
  )
}
