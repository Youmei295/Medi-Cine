import { Button } from '../../components/ui'

const paths = {
  warning: 'M12 3 2 21h20L12 3ZM12 9v5m0 3v.2',
  seats: 'M5 11V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v5M5 19v2m14-2v2M3 11a2 2 0 0 1 2 2v1h14v-1a2 2 0 0 1 4 0v4a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2Z',
  edit: 'M14 5l5 5M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  refresh: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  plus: 'M12 5v14M5 12h14',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  film: 'M3 4h18v16H3zM7 4v16m10-16v16M3 9h4m10 0h4M3 15h4m10 0h4M7 12h10',
  prev: 'm15 6-6 6 6 6',
  next: 'm9 6 6 6-6 6',
}

export function CatalogueIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={name === 'more' ? 3.5 : 1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}

interface HeaderProps {
  title: string
  shortTitle?: string
  count?: number
  unit: string
  loading: boolean
  onRefresh: () => void
  createId: string
  createLabel: string
  onCreate: () => void
  createDisabled?: boolean
}

export function CatalogueHeader({
  title, shortTitle, count, unit, loading, onRefresh, createId, createLabel, onCreate, createDisabled,
}: HeaderProps) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <h1 className="display-wide text-base font-bold min-[360px]:text-step-1 sm:text-step-2">
          {shortTitle ? (
            <><span className="max-sm:sr-only">{title}</span><span aria-hidden="true" className="sm:hidden">{shortTitle}</span></>
          ) : title}
        </h1>
        {count !== undefined && (
          <span className="rounded-full bg-aisle px-2.5 py-1 text-caption font-semibold tabular-nums text-screen">
            {count}<span className="sr-only"> {unit} trong danh mục</span>
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button type="button" aria-label="Làm mới" title="Làm mới" disabled={loading}
          className="grid size-10 place-items-center rounded-control border border-seat-line text-dust hover:border-lamp hover:text-screen disabled:opacity-50"
          onClick={onRefresh}>
          <CatalogueIcon name="refresh" />
        </button>
        <Button size="sm" className="min-h-10 max-sm:w-10 max-sm:px-0" id={createId} title={createLabel}
          disabled={createDisabled} onClick={onCreate}>
          <CatalogueIcon name="plus" /><span className="max-sm:sr-only">{createLabel}</span>
        </Button>
      </div>
    </header>
  )
}

interface ToolbarProps<Status extends string> {
  prefix: string
  statuses: { value: Status; label: string; total: number }[]
  status: Status
  onStatus: (status: Status) => void
  searchTerm: string
  query: string
  onQuery: (query: string) => void
  filter: {
    name: string
    label: string
    options: string[]
    value: string
    onChange: (value: string) => void
  }
}

export function StatusTabs<Status extends string>({
  prefix, statuses, status, onStatus, compact,
}: Pick<ToolbarProps<Status>, 'prefix' | 'statuses' | 'status' | 'onStatus'> & { compact?: boolean }) {
  return (
    <div id={`${prefix}-status`} role="group" aria-label="Trạng thái"
      className={compact
        ? 'grid grid-cols-3 gap-x-1 text-xs sm:flex sm:flex-wrap sm:gap-x-5 sm:text-sm'
        : 'flex w-full flex-wrap justify-between gap-x-2 text-xs whitespace-nowrap min-[400px]:text-sm sm:w-auto sm:gap-x-5'}>
      {statuses.map(({ value, label, total }) => (
        <button key={value} type="button" name="status" value={value} aria-pressed={status === value}
          onClick={() => onStatus(value)}
          className={`flex items-center gap-1 border-b-2 py-2.5 max-[360px]:flex-col sm:gap-1.5 font-semibold focus-visible:-outline-offset-2 ${status === value
            ? 'border-lamp text-lamp' : 'border-transparent text-dust hover:text-screen'}`}>
          {value === 'INACTIVE' ? (
            <><span className="max-sm:sr-only">{label}</span><span aria-hidden="true" className="sm:hidden">Đã ngưng</span></>
          ) : label}
          <span className="text-xs tabular-nums">{total}</span>
        </button>
      ))}
    </div>
  )
}

export function CatalogueToolbar<Status extends string>({
  prefix, statuses, status, onStatus, searchTerm, query, onQuery, filter,
}: ToolbarProps<Status>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
      <StatusTabs prefix={prefix} statuses={statuses} status={status} onStatus={onStatus} />
      <div className="flex w-full flex-wrap items-center gap-2 xl:w-auto">
        <label className="relative min-w-0 flex-1 max-[380px]:basis-full xl:w-60">
          <span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-dust"><CatalogueIcon name="search" /></span>
          <input aria-label={`Tìm theo ${searchTerm}`} type="search" placeholder={`Tìm ${searchTerm}…`} id={`${prefix}-search`} name="search"
            className="h-10 w-full rounded-control border border-seat-line bg-house pr-3 pl-10 text-sm placeholder:text-dust"
            value={query} onChange={(e) => onQuery(e.target.value)} />
        </label>
        <select id={`${prefix}-${filter.name}`} name={filter.name} aria-label={filter.label}
          className="h-10 w-full min-[380px]:w-44 rounded-control border border-seat-line bg-house px-3 text-sm"
          value={filter.value} onChange={(e) => filter.onChange(e.target.value)}>
          <option value="">Tất cả {filter.label.toLocaleLowerCase('vi')}</option>
          {filter.options.map((option) => <option key={option}>{option}</option>)}
        </select>
      </div>
    </div>
  )
}
