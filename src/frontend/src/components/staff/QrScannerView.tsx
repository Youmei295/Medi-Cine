import jsQR from 'jsqr'
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type RefObject } from 'react'
import { Button, Notice } from '../ui'

interface BarcodeDetectorHit {
  rawValue?: string
}

interface BarcodeDetectorInstance {
  detect(source: ImageBitmapSource): Promise<BarcodeDetectorHit[]>
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorInstance
  getSupportedFormats?: () => Promise<string[]>
}

export type CameraStatus = 'idle' | 'starting' | 'active' | 'error'

export interface QrScannerViewProps {
  /** Called with decoded QR string only; raw camera frames never leave the browser. */
  onDetected: (decodedText: string) => void
  /** Pauses continuous scanning while a ticket preview, modal, or submission is active. */
  paused?: boolean
  /** Disables scanning triggers when no showtime is selected. */
  disabled?: boolean
  /** Button treatment when a ticket result has the primary action. */
  startButtonVariant?: 'primary' | 'secondary'
  /** Reports camera status updates to the parent panel header. */
  onStatusChange?: (status: CameraStatus) => void
  /** Reports local QR image decoding progress to the parent trigger button. */
  onDecodingFileChange?: (decoding: boolean) => void
  /** Ref populated with a callback that opens the local QR image picker. */
  fileTriggerRef?: RefObject<(() => void) | null>
}

const SCAN_INTERVAL_MS = 180
const DUPLICATE_COOLDOWN_MS = 2500
const MAX_IMAGE_DIMENSION = 1600

async function resolveNativeQrDetector(): Promise<BarcodeDetectorInstance | null> {
  const Ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector
  if (!Ctor) return null
  try {
    if (typeof Ctor.getSupportedFormats === 'function') {
      const formats = await Ctor.getSupportedFormats()
      if (!formats.includes('qr_code')) return null
    }
    return new Ctor({ formats: ['qr_code'] })
  } catch {
    return null
  }
}

function mapCameraError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return 'Trình duyệt chưa được cấp quyền camera. Hãy cấp quyền truy cập camera hoặc chọn ảnh mã QR.'
    }
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return 'Không tìm thấy camera trên thiết bị này. Hãy chọn ảnh mã QR hoặc nhập mã vé thủ công.'
    }
    if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      return 'Không thể mở camera vì thiết bị đang được ứng dụng khác sử dụng.'
    }
    if (err.name === 'OverconstrainedError') {
      return 'Camera không đáp ứng cấu hình quét mã. Hãy thử chọn ảnh mã QR hoặc nhập mã thủ công.'
    }
  }
  return 'Không thể khởi động camera. Hãy kiểm tra quyền trình duyệt hoặc dùng ảnh mã QR.'
}

function decodeCanvasWithJsQr(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): string | null {
  if (canvas.width === 0 || canvas.height === 0) return null
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const hit = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' })
  const value = hit?.data.trim()
  return value || null
}

function loadImageFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('IMAGE_LOAD_FAILED'))
    }
    img.src = objectUrl
  })
}

export function QrScannerView({
  onDetected,
  paused = false,
  disabled = false,
  startButtonVariant = 'primary',
  onStatusChange,
  onDecodingFileChange,
  fileTriggerRef,
}: QrScannerViewProps) {
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('idle')
  const [cameraError, setCameraError] = useState<string | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [decodingFile, setDecodingFile] = useState(false)

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const rafRef = useRef<number | null>(null)
  const detectorRef = useRef<BarcodeDetectorInstance | null>(null)
  const detectorFailedRef = useRef(false)
  const lastScanAtRef = useRef(0)
  const lastDetectedRef = useRef<{ text: string; at: number } | null>(null)
  const startSessionRef = useRef(0)

  const onDetectedRef = useRef(onDetected)
  const pausedRef = useRef(paused)
  const disabledRef = useRef(disabled)

  useEffect(() => {
    onDetectedRef.current = onDetected
    pausedRef.current = paused
    disabledRef.current = disabled
  }, [onDetected, paused, disabled])

  useEffect(() => {
    onStatusChange?.(cameraStatus)
  }, [cameraStatus, onStatusChange])

  useEffect(() => {
    onDecodingFileChange?.(decodingFile)
  }, [decodingFile, onDecodingFileChange])

  useEffect(() => {
    if (!fileTriggerRef) return
    fileTriggerRef.current = () => {
      fileInputRef.current?.click()
    }
    return () => {
      fileTriggerRef.current = null
    }
  }, [fileTriggerRef])

  const stopCamera = useCallback(() => {
    startSessionRef.current += 1
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop()
      }
      streamRef.current = null
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null
    }
    setCameraStatus('idle')
  }, [])

  useEffect(() => {
    return () => {
      pausedRef.current = true
      startSessionRef.current += 1
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop()
        }
        streamRef.current = null
      }
    }
  }, [])

  const emitDetection = useCallback((rawText: string) => {
    if (pausedRef.current || disabledRef.current) return
    const cleaned = rawText.trim()
    if (!cleaned) return
    const now = Date.now()
    const prev = lastDetectedRef.current
    if (prev && prev.text === cleaned && now - prev.at < DUPLICATE_COOLDOWN_MS) {
      return
    }
    lastDetectedRef.current = { text: cleaned, at: now }
    onDetectedRef.current(cleaned)
  }, [])

  const decodeVideoFrame = useCallback(async () => {
    const video = videoRef.current
    if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return
    if (video.videoWidth === 0 || video.videoHeight === 0) return

    if (detectorRef.current && !detectorFailedRef.current) {
      try {
        const hits = await detectorRef.current.detect(video)
        const match = hits.find((item) => item.rawValue && item.rawValue.trim().length > 0)
        if (match?.rawValue) {
          emitDetection(match.rawValue)
          return
        }
      } catch {
        detectorFailedRef.current = true
      }
    }

    if (!canvasRef.current) {
      canvasRef.current = document.createElement('canvas')
    }
    const canvas = canvasRef.current
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const decoded = decodeCanvasWithJsQr(canvas, ctx)
    if (decoded) {
      emitDetection(decoded)
    }
  }, [emitDetection])

  useEffect(() => {
    if (cameraStatus !== 'active') return

    let cancelled = false
    let busyDecoding = false

    const tick = (now: number) => {
      if (cancelled) return
      if (!pausedRef.current && !disabledRef.current && !busyDecoding && now - lastScanAtRef.current >= SCAN_INTERVAL_MS) {
        lastScanAtRef.current = now
        busyDecoding = true
        void decodeVideoFrame().finally(() => {
          busyDecoding = false
        })
      }
      rafRef.current = requestAnimationFrame(tick)
    }

    rafRef.current = requestAnimationFrame(tick)
    return () => {
      cancelled = true
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [cameraStatus, decodeVideoFrame])

  const startCamera = useCallback(async () => {
    setCameraError(null)
    setFileError(null)

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setCameraStatus('error')
      setCameraError(
        'Trình duyệt không hỗ trợ camera hoặc trang chưa chạy trên kết nối an toàn (HTTPS / localhost). Hãy chọn ảnh mã QR hoặc nhập mã vé thủ công.',
      )
      return
    }

    const sessionId = ++startSessionRef.current
    setCameraStatus('starting')

    try {
      const [stream, nativeDetector] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        }),
        resolveNativeQrDetector(),
      ])

      if (sessionId !== startSessionRef.current) {
        for (const track of stream.getTracks()) track.stop()
        return
      }

      streamRef.current = stream
      detectorRef.current = nativeDetector
      detectorFailedRef.current = false

      const video = videoRef.current
      if (!video) {
        stopCamera()
        return
      }
      video.srcObject = stream
      await video.play()

      if (sessionId !== startSessionRef.current) {
        stopCamera()
        return
      }

      lastScanAtRef.current = 0
      setCameraStatus('active')
    } catch (err) {
      if (sessionId !== startSessionRef.current) return
      stopCamera()
      setCameraStatus('error')
      setCameraError(mapCameraError(err))
    }
  }, [stopCamera])

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    setFileError(null)
    setDecodingFile(true)
    try {
      const img = await loadImageFile(file)
      const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
      const width = Math.max(1, Math.round(img.naturalWidth * scale))
      const height = Math.max(1, Math.round(img.naturalHeight * scale))

      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) {
        setFileError('Trình duyệt không tạo được khung vẽ để giải mã ảnh QR.')
        return
      }
      ctx.drawImage(img, 0, 0, width, height)

      let decoded = decodeCanvasWithJsQr(canvas, ctx)
      if (!decoded) {
        const detector = detectorRef.current ?? (await resolveNativeQrDetector())
        if (detector) {
          try {
            const hits = await detector.detect(canvas)
            decoded = hits.find((item) => item.rawValue && item.rawValue.trim().length > 0)?.rawValue?.trim() ?? null
          } catch {
            decoded = null
          }
        }
      }

      if (!decoded) {
        setFileError('Không tìm thấy mã QR hợp lệ trong ảnh đã chọn. Hãy thử ảnh rõ nét hơn hoặc nhập mã vé thủ công.')
        return
      }

      lastDetectedRef.current = null
      emitDetection(decoded)
    } catch {
      setFileError('Không đọc được ảnh đã chọn. Chọn một ảnh PNG hoặc JPG rõ mã QR.')
    } finally {
      setDecodingFile(false)
    }
  }

  return (
    <div className="grid min-w-0 gap-3">
      <input
        ref={fileInputRef}
        id="staff-qr-file"
        name="qrImage"
        type="file"
        accept="image/*"
        tabIndex={-1}
        aria-label="Chọn ảnh mã QR từ thiết bị"
        className="sr-only"
        onChange={(e) => void handleFileChange(e)}
      />

      <div
        className={
          cameraStatus === 'active'
            ? 'relative overflow-hidden rounded-panel border border-seat-line bg-house'
            : 'flex flex-col items-center justify-center gap-2 rounded-panel border border-dashed border-seat-line bg-house px-4 py-4 text-center sm:py-5'
        }
      >
        <div className={cameraStatus === 'active' ? 'relative w-full' : 'hidden'}>
          <video
            ref={videoRef}
            playsInline
            muted
            aria-label="Khung hình camera quét mã QR"
            className="aspect-video lg:max-h-[clamp(12rem,calc(100dvh-35rem),28rem)] w-full object-contain"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center p-6"
          >
            <div className={`relative aspect-square h-full max-h-64 w-auto max-w-full ${paused || disabled ? 'text-seat-line' : 'text-lamp/80'}`}>
              <span className="absolute left-0 top-0 size-5 rounded-tl-sm border-l-2 border-t-2 border-current" />
              <span className="absolute right-0 top-0 size-5 rounded-tr-sm border-r-2 border-t-2 border-current" />
              <span className="absolute bottom-0 left-0 size-5 rounded-bl-sm border-b-2 border-l-2 border-current" />
              <span className="absolute bottom-0 right-0 size-5 rounded-br-sm border-b-2 border-r-2 border-current" />
            </div>
          </div>
        </div>

        {cameraStatus !== 'active' && (
          <>
            <span
              aria-hidden="true"
              className="flex size-11 items-center justify-center rounded-control border border-seat-line text-dust"
            >
              <ScannerIcon active={cameraStatus === 'starting'} />
            </span>
            <p className="text-step-0 font-bold text-screen">
              {cameraStatus === 'starting'
                ? 'Đang khởi động camera…'
                : cameraStatus === 'error'
                  ? 'Không sử dụng được camera'
                  : disabled
                    ? 'Hãy chọn suất chiếu trước'
                    : 'Sẵn sàng để quét'}
            </p>
            {cameraStatus === 'starting' && (
              <p className="max-w-xs text-caption text-dust">Cho phép truy cập camera khi trình duyệt hỏi.</p>
            )}
            <div className="mt-1">
              {cameraStatus === 'starting' ? (
                <Button id="staff-stop-camera" variant="secondary" size="sm" onClick={stopCamera}>
                  Tắt camera
                </Button>
              ) : (
                <Button id="staff-start-camera" variant={startButtonVariant} size="sm" disabled={disabled} onClick={() => void startCamera()}>
                  Bật camera quét mã
                </Button>
              )}
            </div>
          </>
        )}

        {cameraStatus === 'active' && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-aisle bg-wall px-3.5 py-2 text-caption">
            <span className="inline-flex items-center gap-2 font-semibold text-screen">
              <ScannerIcon active={!paused && !disabled} />
              <span>
                {paused
                  ? 'Đang tạm dừng quét'
                  : disabled
                    ? 'Đang chờ chọn suất chiếu'
                    : 'Đang quét mã QR liên tục…'}
              </span>
            </span>
            <Button id="staff-stop-camera" variant="secondary" size="sm" onClick={stopCamera}>
              Tắt camera
            </Button>
          </div>
        )}
      </div>

      {cameraError && (
        <Notice tone="warning" title="Không sử dụng được camera">
          {cameraError}
        </Notice>
      )}

      {fileError && (
        <Notice tone="warning" title="Không giải mã được ảnh mã QR">
          {fileError}
        </Notice>
      )}
    </div>
  )
}

function ScannerIcon({ active }: { active: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`size-5 shrink-0 ${active ? 'text-lamp' : 'text-dust'}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
    >
      <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" strokeLinecap="round" />
      <rect x="8" y="8" width="8" height="8" rx="1" />
    </svg>
  )
}
