import { useState, type FormEvent } from 'react'
import { Field, FormDialog, Input, Select } from '../../ui'
import { SEAT_TYPE_LABEL } from '../../seat-map/seatVisual'
import type { SeatConfig } from '../../../types/api'
import type { Layout } from './layoutChanges'
import { cellKey, rowCode } from './roomLayoutGeometry'

interface Props {
  seat: SeatConfig
  layout: Layout
  onClose: () => void
  onApply: (next: Layout) => void
}

export default function SeatProperties({ seat, layout, onClose, onApply }: Props) {
  const [label, setLabel] = useState(seat.label)
  const [status, setStatus] = useState(seat.operationalStatus)
  const [error, setError] = useState('')
  function submit(event: FormEvent) {
    event.preventDefault()
    const name = label.trim()
    if (!name) return setError('Nhập nhãn ghế.')
    if ([...layout.seats.values()].some((s) => s.id !== seat.id && s.label.trim() === name)) {
      return setError(`Nhãn “${name}” bị trùng.`)
    }
    const seats = new Map(layout.seats)
    seats.set(cellKey(seat.row, seat.number), { ...seat, label: name, operationalStatus: status })
    onApply({ ...layout, seats })
  }

  return (
    <FormDialog title={`Ghế ${seat.label}`} onClose={onClose} onSubmit={submit} submitLabel="Áp dụng">
      <dl className="grid grid-cols-2 gap-4 border-b border-aisle pb-4">
        <div>
          <dt className="text-caption text-dust">Vị trí</dt>
          <dd id="admin-room-seat-position" className="font-semibold">
            Hàng {rowCode(seat.row)}, cột {seat.number}
            {seat.type === 'SWEETBOX' && seat.number < layout.columns && !layout.seats.has(cellKey(seat.row, seat.number + 1)) && (
              <>–{seat.number + 1}</>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-caption text-dust">Loại ghế</dt>
          <dd id="admin-room-seat-type" className="font-semibold">{SEAT_TYPE_LABEL[seat.type]}</dd>
        </div>
      </dl>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="admin-room-seat-label" label="Nhãn ghế" required error={error}>
          <Input name="label" value={label} maxLength={20} onChange={(event) => { setError(''); setLabel(event.target.value) }} />
        </Field>
        <Field id="admin-room-seat-status" label="Trạng thái">
          <Select name="operationalStatus" value={status} onChange={(event) => setStatus(event.target.value as SeatConfig['operationalStatus'])}>
            <option value="ACTIVE">Hoạt động</option>
            <option value="OUT_OF_SERVICE">Tạm ngưng</option>
          </Select>
        </Field>
      </div>
    </FormDialog>
  )
}
