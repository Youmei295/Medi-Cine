import { usePageTitle } from '../../lib/pageTitle'
import { LinkButton, Panel } from '../../components/ui'

/** Unknown address inside /staff or /admin: shown within the shell so the sidebar stays available. */
export default function AdminNotFoundPage() {
  usePageTitle('Không tìm thấy trang')
  return (
    <Panel className="max-w-prose">
      <h1 className="display-wide text-step-3 font-bold">Không tìm thấy trang</h1>
      <p className="mt-2 text-dust">Địa chỉ này không có trong khu vực nội bộ. Chọn một mục ở thanh bên để tiếp tục.</p>
      <div className="mt-5">
        <LinkButton to="/" variant="secondary">
          Về trang khách hàng
        </LinkButton>
      </div>
    </Panel>
  )
}
