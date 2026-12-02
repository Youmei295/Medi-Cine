import { Panel, StatusBadge } from '../../components/ui'
import { usePageTitle } from '../../lib/pageTitle'

export interface WorkspacePlaceholderProps {
  title: string
  uc: string
  owner: string
  description: string
}

/** Temporary route target for upcoming Admin/Staff screens while teams build in parallel. */
export default function AdminWorkspacePlaceholder({ title, uc, owner, description }: WorkspacePlaceholderProps) {
  usePageTitle(title)
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="display-wide text-step-3 font-bold">{title}</h1>
          <p className="mt-1 text-dust">{description}</p>
        </div>
        <StatusBadge status="DRAFT" labelOverride={`${uc} · Đang chờ triển khai`} />
      </div>
      <Panel>
        <p className="text-dust">
          Khu vực này đã được gắn route và bảo vệ quyền theo <span className="text-screen">AdminLayout</span>. Phụ trách:{' '}
          <span className="font-semibold text-screen">{owner}</span>.
        </p>
      </Panel>
    </div>
  )
}
