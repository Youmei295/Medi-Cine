import type { ReactNode } from 'react'
import { Button } from './Button'

export interface Column<T> {
  key: string
  header: string
  align?: 'left' | 'right' | 'center'
  /** Applies tabular-nums for money, counts, times and codes. */
  tabular?: boolean
  /** Keeps short values on one line: badges, buttons, durations, times. Long text columns wrap instead. */
  nowrap?: boolean
  render: (row: T) => ReactNode
}

export interface DataTableProps<T> {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  dataRowKey?: (row: T) => string
  caption?: string
}

const ALIGN_CLASS = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
}

/**
 * Shared table for Admin CRUD pages and Customer booking history.
 * Horizontally scrollable inside its panel on narrow screens so the page never overflows.
 */
export function DataTable<T>({ columns, rows, rowKey, dataRowKey, caption }: DataTableProps<T>) {
  return (
    <div className="overflow-x-auto rounded-panel border border-aisle bg-wall">
      <table className="w-full min-w-[38rem] border-collapse text-step-0">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr className="border-b border-aisle text-caption text-dust">
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className={`whitespace-nowrap px-4 py-3 font-semibold ${ALIGN_CLASS[col.align ?? 'left']}`}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-aisle">
          {rows.map((row) => (
            <tr key={rowKey(row)} data-row-key={dataRowKey?.(row)} className="hover:bg-house/40">
              {columns.map((col) => (
                <td
                  key={col.key}
                  className={`px-4 py-3.5 align-middle ${ALIGN_CLASS[col.align ?? 'left']} ${col.tabular ? 'tabular' : ''} ${col.nowrap ? 'whitespace-nowrap' : ''}`}
                >
                  {col.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function CursorPagination({
  buttonId,
  hasMore,
  loading,
  onLoadMore,
}: {
  buttonId?: string
  hasMore: boolean
  loading: boolean
  onLoadMore: () => void
}) {
  if (!hasMore) return null
  return (
    <div className="mt-5 flex justify-center">
      <Button id={buttonId} variant="secondary" busy={loading} busyLabel="Đang tải thêm…" onClick={onLoadMore}>
        Tải thêm
      </Button>
    </div>
  )
}
