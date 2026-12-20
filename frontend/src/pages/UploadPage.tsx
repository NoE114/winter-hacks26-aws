/* Upload page — choose or record a cooking video, then upload to S3.
   Developer 1 deliverables: camera recording + file upload, presigned URL,
   progress, error handling, status polling, recipe result rendering.
   UI: Claymorphism second pass — mobile-first (360–430px), older-user
   accessibility, single card, clay choice tiles, timer pill.
   Logic unchanged; routes, copy, and UX identical. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { AlertCircleIcon, Camera, Upload, Play } from 'lucide-react'
import { ZodError } from 'zod'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'
import { isMockApiEnabled } from '../lib/api'
import { ApiError } from '../lib/api/client'
import {
  needsCompression,
  runUploadFlow,
  validateReadyForUpload,
  validateVideoFile,
  validateVideoMeta,
} from '../features/upload/uploadFlow'
import type { UploadProgress } from '../features/upload/uploadFlow'
import type { CompressionProgress } from '../lib/media/compressVideo'
import {
  formatBytes,
  formatDuration,
  MAX_DURATION_SECONDS,
  MAX_UPLOAD_BYTES,
} from '../lib/media/limits'
import { readVideoMeta } from '../lib/media/videoMeta'
import {
  MAX_RECORDING_SECONDS,
  canRecordVideo,
  pickRecordingMimeType,
  recordingFileExtension,
  startCameraStream,
  stopStream,
} from '../lib/media/recording'

function progressLabel(progress: UploadProgress | null): string {
  if (!progress) return 'Ready to upload.'
  if (progress.phase === 'presign') return 'Preparing your upload...'
  if (progress.phase === 'uploading') {
    return `Sending video… ${progress.percent ?? 0}%`
  }
  return 'Upload complete.'
}

type RecordState = 'idle' | 'recording' | 'paused' | 'preview'

export default function UploadPage() {
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const liveVideoRef = useRef<HTMLVideoElement | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const startedAtRef = useRef<number>(0)
  const elapsedBeforePauseRef = useRef<number>(0)

  const [mode, setMode] = useState<'upload' | 'record'>('upload')
  const [recordState, setRecordState] = useState<RecordState>('idle')
  const [elapsedSec, setElapsedSec] = useState(0)
  const [cameraReady, setCameraReady] = useState(false)
  const [recordError, setRecordError] = useState<string | null>(null)

  const [file, setFile] = useState<File | null>(null)
  const [sourceFile, setSourceFile] = useState<File | null>(null)
  const [duration, setDuration] = useState<number | null>(null)
  const [metaError, setMetaError] = useState<string | null>(null)
  const [readingMeta, setReadingMeta] = useState(false)
  const [confirmReady, setConfirmReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<UploadProgress | null>(null)
  const [remainingUploads, setRemainingUploads] = useState<number | null>(null)

  const [compression, setCompression] = useState<CompressionProgress | null>(
    null,
  )
  const [compressing, setCompressing] = useState(false)
  const [compressionSupported, setCompressionSupported] = useState<
    boolean | null
  >(null)
  const [compressionSupportReason, setCompressionSupportReason] = useState<
    string | null
  >(null)

  const previewUrl = useMemo(
    () => (file ? URL.createObjectURL(file) : null),
    [file],
  )

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  useEffect(() => {
    let active = true
    void import('../lib/media/compressVideo')
      .then(({ canCompressInBrowser }) => canCompressInBrowser())
      .then((result) => {
        if (!active) return
        setCompressionSupported(result.ok)
        setCompressionSupportReason(result.reason ?? null)
      })
      .catch(() => {
        if (!active) return
        setCompressionSupported(false)
        setCompressionSupportReason(
          'Could not check browser compression support.',
        )
      })
    return () => {
      active = false
    }
  }, [])

  function clearTimer() {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
  }

  function stopCamera() {
    stopStream(streamRef.current)
    streamRef.current = null
    if (liveVideoRef.current) liveVideoRef.current.srcObject = null
    setCameraReady(false)
  }

  function resetCompression() {
    abortRef.current?.abort()
    abortRef.current = null
    setCompression(null)
    setCompressing(false)
  }

  function clearSelection() {
    resetCompression()
    setFile(null)
    setSourceFile(null)
    setDuration(null)
    setMetaError(null)
    setConfirmReady(false)
    setProgress(null)
    setError(null)
    setReadingMeta(false)
    if (inputRef.current) inputRef.current.value = ''
  }

  function resetRecording(keepError = false) {
    clearTimer()
    const recorder = mediaRecorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        /* ignore */
      }
    }
    mediaRecorderRef.current = null
    chunksRef.current = []
    stopCamera()
    setRecordState('idle')
    setElapsedSec(0)
    elapsedBeforePauseRef.current = 0
    startedAtRef.current = 0
    if (!keepError) setRecordError(null)
  }

  useEffect(() => {
    return () => {
      clearTimer()
      abortRef.current?.abort()
      const recorder = mediaRecorderRef.current
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop()
        } catch {
          /* ignore */
        }
      }
      stopStream(streamRef.current)
    }
  }, [])

  function pickFile(next: File | null) {
    resetCompression()
    setError(null)
    setProgress(null)
    setDuration(null)
    setMetaError(null)
    setConfirmReady(false)
    setSourceFile(next)
    if (!next) {
      setFile(null)
      return
    }
    const problem = validateVideoFile(next)
    if (problem) {
      setFile(null)
      setError(problem)
      return
    }
    setFile(next)
  }

  async function handleLoadedMetadata(target: HTMLVideoElement) {
    if (mode === 'record' && file === sourceFile && duration !== null) return
    const nextDuration = Number.isFinite(target.duration)
      ? target.duration
      : null
    setDuration(nextDuration)
    if (!file) return
    setReadingMeta(true)
    try {
      const meta = await readVideoMeta(file)
      setDuration(meta.durationSec)
      const problem = validateVideoMeta(file, meta)
      if (problem) {
        setMetaError(problem)
        setConfirmReady(false)
      } else {
        setMetaError(null)
      }
    } catch (cause) {
      setMetaError(
        cause instanceof Error
          ? cause.message
          : 'Could not read video metadata.',
      )
      setConfirmReady(false)
    } finally {
      setReadingMeta(false)
    }
  }

  async function handleCompress() {
    if (!file || compressing || busy) return
    if (compressionSupported === false) {
      setError(
        compressionSupportReason ??
          'Compression is not supported in this browser.',
      )
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    setCompressing(true)
    setError(null)
    setConfirmReady(false)
    setCompression({
      phase: 'checking',
      percent: null,
      message: 'Checking video...',
    })
    try {
      const { compressVideoFile } = await import('../lib/media/compressVideo')
      const result = await compressVideoFile(file, {
        signal: controller.signal,
        onProgress: setCompression,
      })
      setFile(result.file)
      setCompression({
        phase: 'done',
        percent: 100,
        message: result.skipped
          ? (result.reason ?? 'No compression needed.')
          : `Compressed ${formatBytes(result.originalBytes)} → ${formatBytes(result.outputBytes)}.`,
      })
      setDuration(null)
      setMetaError(null)
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : 'Compression failed.'
      if (message === 'Compression canceled.') {
        setCompression({ phase: 'canceled', percent: null, message })
      } else {
        setError(message)
        setCompression(null)
      }
    } finally {
      setCompressing(false)
      if (abortRef.current === controller) abortRef.current = null
    }
  }

  async function setupCamera() {
    setRecordError(null)
    const support = canRecordVideo()
    if (!support.ok) {
      setRecordError(support.reason ?? 'Recording is not supported.')
      return
    }
    try {
      stopCamera()
      const stream = await startCameraStream()
      streamRef.current = stream
      if (liveVideoRef.current) {
        liveVideoRef.current.srcObject = stream
        await liveVideoRef.current.play().catch(() => undefined)
      }
      setCameraReady(true)
    } catch (cause) {
      stopCamera()
      const name = cause instanceof DOMException ? cause.name : ''
      if (name === 'NotAllowedError')
        setRecordError(
          'Camera access was not allowed. Please allow camera access and try again, or upload a video file instead.',
        )
      else if (name === 'NotFoundError')
        setRecordError('No camera or microphone was found on this device.')
      else
        setRecordError(
          cause instanceof Error ? cause.message : 'Could not start camera.',
        )
    }
  }

  function startRecording() {
    if (!streamRef.current) {
      setRecordError('Start the camera first.')
      return
    }
    if (typeof MediaRecorder === 'undefined') {
      setRecordError('Recording is not supported in this browser.')
      return
    }
    setRecordError(null)
    setError(null)
    clearSelection()
    chunksRef.current = []
    const mimeType = pickRecordingMimeType()
    let recorder: MediaRecorder
    try {
      recorder = new MediaRecorder(streamRef.current, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 2_500_000,
        audioBitsPerSecond: 128_000,
      })
    } catch (cause) {
      setRecordError(
        cause instanceof Error ? cause.message : 'Could not start recording.',
      )
      return
    }
    mediaRecorderRef.current = recorder
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data)
    }
    recorder.onerror = () => {
      setRecordError('Recording failed. Try again.')
      clearTimer()
      setRecordState('idle')
    }
    recorder.onstop = () => {
      clearTimer()
      const finalElapsed = Math.min(
        MAX_RECORDING_SECONDS,
        elapsedBeforePauseRef.current +
          (startedAtRef.current
            ? (Date.now() - startedAtRef.current) / 1000
            : 0),
      )
      const actualMime = recorder.mimeType || mimeType || 'video/webm'
      const blob = new Blob(chunksRef.current, { type: actualMime })
      chunksRef.current = []
      stopCamera()
      if (blob.size === 0) {
        setRecordError('Recording produced no video. Try again.')
        setRecordState('idle')
        return
      }
      const ext = recordingFileExtension(actualMime)
      const recorded = new File(
        [blob],
        `chopframe-recording-${Date.now()}.${ext}`,
        { type: actualMime.split(';')[0], lastModified: Date.now() },
      )
      setFile(recorded)
      setSourceFile(recorded)
      setDuration(finalElapsed)
      setRecordState('preview')
      setElapsedSec(Math.round(finalElapsed))
      elapsedBeforePauseRef.current = 0
      startedAtRef.current = 0
    }

    elapsedBeforePauseRef.current = 0
    startedAtRef.current = Date.now()
    setElapsedSec(0)
    setRecordState('recording')
    recorder.start(250)

    clearTimer()
    timerRef.current = window.setInterval(() => {
      const next = Math.min(
        MAX_RECORDING_SECONDS,
        elapsedBeforePauseRef.current +
          (Date.now() - startedAtRef.current) / 1000,
      )
      setElapsedSec(Math.floor(next))
      if (next >= MAX_RECORDING_SECONDS) {
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop()
          } catch {
            /* ignore */
          }
        }
      }
    }, 250)
  }

  function pauseRecording() {
    const recorder = mediaRecorderRef.current
    if (!recorder || recorder.state !== 'recording') return
    elapsedBeforePauseRef.current = Math.min(
      MAX_RECORDING_SECONDS,
      elapsedBeforePauseRef.current +
        (Date.now() - startedAtRef.current) / 1000,
    )
    startedAtRef.current = 0
    try {
      recorder.pause()
    } catch {
      return
    }
    clearTimer()
    setElapsedSec(Math.floor(elapsedBeforePauseRef.current))
    setRecordState('paused')
  }

  function resumeRecording() {
    const recorder = mediaRecorderRef.current
    if (!recorder || recorder.state !== 'paused') return
    try {
      recorder.resume()
    } catch {
      return
    }
    startedAtRef.current = Date.now()
    setRecordState('recording')
    clearTimer()
    timerRef.current = window.setInterval(() => {
      const next = Math.min(
        MAX_RECORDING_SECONDS,
        elapsedBeforePauseRef.current +
          (Date.now() - startedAtRef.current) / 1000,
      )
      setElapsedSec(Math.floor(next))
      if (next >= MAX_RECORDING_SECONDS && recorder.state !== 'inactive') {
        try {
          recorder.stop()
        } catch {
          /* ignore */
        }
      }
    }, 250)
  }

  function stopRecording() {
    const recorder = mediaRecorderRef.current
    if (!recorder || recorder.state === 'inactive') return
    if (recorder.state === 'recording') {
      elapsedBeforePauseRef.current = Math.min(
        MAX_RECORDING_SECONDS,
        elapsedBeforePauseRef.current +
          (Date.now() - startedAtRef.current) / 1000,
      )
      startedAtRef.current = 0
    }
    clearTimer()
    try {
      recorder.stop()
    } catch {
      /* ignore */
    }
  }

  function retakeRecording() {
    clearSelection()
    resetRecording()
    void setupCamera()
  }

  async function submit() {
    if (!file || duration === null || busy || readingMeta || compressing) return
    const problem = validateReadyForUpload(
      file,
      duration !== null ? { durationSec: duration, width: 0, height: 0 } : null,
    )
    if (problem) {
      setError(problem)
      return
    }
    if (!confirmReady) {
      setConfirmReady(true)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await runUploadFlow(
        file,
        setProgress,
        duration,
        mode === 'record' ? 'recording' : 'upload',
      )
      if (typeof result.remainingUploads === 'number') {
        setRemainingUploads(result.remainingUploads)
      }
      navigate(`/jobs/${result.jobId}`)
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (typeof cause.remainingUploads === 'number') {
          setRemainingUploads(cause.remainingUploads)
        }
        setError(cause.message)
      } else {
        setError(
          cause instanceof Error && !(cause instanceof ZodError)
            ? cause.message
            : 'Upload failed. Check your connection and try again.',
        )
      }
      setProgress(null)
      setConfirmReady(false)
    } finally {
      setBusy(false)
    }
  }

  const mock = isMockApiEnabled()
  const mustCompress = file ? needsCompression(file) : false
  const canSubmit =
    !!file &&
    duration !== null &&
    !busy &&
    !readingMeta &&
    !compressing &&
    !metaError &&
    !mustCompress &&
    recordState !== 'recording' &&
    recordState !== 'paused'
  const recordingSupport = canRecordVideo()

  const continueDisabledReason =
    !file || !duration
      ? 'Choose a video to continue.'
      : metaError || mustCompress
        ? 'Fix the video problem above before continuing.'
        : busy || compressing || readingMeta
          ? 'Please wait, still processing.'
          : recordState === 'recording' || recordState === 'paused'
            ? 'Finish recording before continuing.'
            : null

  return (
    <section className="max-w-[720px] w-full space-y-5 px-4 sm:px-6 lg:px-8">
      <div className="space-y-2">
        <p className="text-sm font-semibold text-forest tracking-wide uppercase">
          Step 1 of 2 — Add your video
        </p>
        <h1 className="text-2xl md:text-3xl font-bold leading-snug clay-reveal">
          {mode === 'upload' ? 'Choose a video' : 'Record a video'}
        </h1>
        <p className="text-muted text-sm leading-relaxed">
          {mode === 'upload'
            ? 'Pick a cooking video from your device (MP4, MOV, or WebM).'
            : 'Record straight from your camera or phone.'}
        </p>
        {remainingUploads !== null && (
          <p className="text-xs text-muted">
            Daily uploads remaining: {remainingUploads}
          </p>
        )}
      </div>

      {mock && (
        <Alert>
          <AlertCircleIcon />
          <AlertTitle>Demo mode</AlertTitle>
          <AlertDescription>
            Upload uses a local mock API. No real video leaves this browser.
          </AlertDescription>
        </Alert>
      )}

      <Card className="upload-card">
        <CardHeader>
          <div className="space-y-3">
            <CardTitle>
              {mode === 'upload' ? 'Video file' : 'Camera'}
            </CardTitle>
            <CardDescription className="text-sm">
              MP4/MOV/WebM. Max {formatDuration(MAX_DURATION_SECONDS)}. Max{' '}
              {formatBytes(MAX_UPLOAD_BYTES)} after compression.
            </CardDescription>
          </div>

          {/* Choice tiles — stacked on mobile, side by side from 640px */}
          <div className="clay-choice-group">
            <button
              type="button"
              aria-pressed={mode === 'upload'}
              className={cn(
                'clay-choice-tile',
                mode === 'upload' ? 'selected' : '',
              )}
              onClick={() => {
                if (mode === 'record') clearSelection()
                setMode('upload')
                resetRecording()
              }}
              disabled={
                busy ||
                compressing ||
                recordState === 'recording' ||
                recordState === 'paused'
              }
            >
              <div className="tile-body">
                <span className="tile-label">Upload file</span>
                <span className="tile-helper">
                  Choose a cooking video from your device
                </span>
              </div>
              <Upload className="tile-icon" />
              <span className="tile-check">✓</span>
            </button>
            <button
              type="button"
              aria-pressed={mode === 'record'}
              className={cn(
                'clay-choice-tile',
                mode === 'record' ? 'selected' : '',
              )}
              onClick={() => {
                setMode('record')
                clearSelection()
                setError(null)
              }}
              disabled={
                busy ||
                compressing ||
                recordState === 'recording' ||
                recordState === 'paused'
              }
            >
              <div className="tile-body">
                <span className="tile-label">Record video</span>
                <span className="tile-helper">
                  Record straight from your camera
                </span>
              </div>
              <Camera className="tile-icon" />
              <span className="tile-check">✓</span>
            </button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {mode === 'upload' && (
            <section className="section">
              <div
                className={cn(
                  'clay-dropzone space-y-3',
                  file ? 'expanded clay-pulse-once' : '',
                )}
                onClick={() => inputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    inputRef.current?.click()
                  }
                }}
              >
                {!file && (
                  <>
                    <Upload
                      className={cn(
                        'clay-dropzone-icon',
                        file ? 'fading' : '',
                      )}
                    />
                    <p className="clay-dropzone-label">
                      Drop a video or tap to browse
                    </p>
                    <p className="clay-dropzone-hint">
                      MP4 / MOV / WebM up to {formatBytes(MAX_UPLOAD_BYTES)}
                    </p>
                  </>
                )}
                {file && (
                  <>
                    <div
                      className={cn(
                        'clay-dropzone-icon',
                        !file ? 'fading' : '',
                      )}
                    >
                      <Play className="size-6" />
                    </div>
                    <p className="clay-dropzone-hint">
                      {formatBytes(file.size)} •
                      {duration ? formatDuration(duration) : 'Loading…'}
                    </p>
                  </>
                )}
                <input
                  ref={inputRef}
                  id="video-file"
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/*"
                  aria-label="Video file"
                  className="hidden"
                  onChange={(event) => pickFile(event.target.files?.[0] ?? null)}
                  disabled={busy || compressing}
                />
              </div>
            </section>
          )}

          {mode === 'record' && (
            <section className="section">
              {!recordingSupport.ok && (
                <Alert variant="destructive">
                  <AlertCircleIcon />
                  <AlertTitle>Recording unavailable</AlertTitle>
                  <AlertDescription>{recordingSupport.reason}</AlertDescription>
                </Alert>
              )}

              {recordState !== 'preview' && (
                <div className="preview-wrap">
                  <video
                    ref={liveVideoRef}
                    autoPlay
                    muted
                    playsInline
                  />
                  {!cameraReady && recordState === 'idle' && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                      <button
                        type="button"
                        onClick={() => void setupCamera()}
                        disabled={busy || compressing || !recordingSupport.ok}
                        className="flex items-center gap-4 rounded-input bg-white/90 px-5 py-4 text-forest font-semibold clay-shadow hover:bg-forest/10 transition-colors"
                      >
                        <Camera className="size-6 mr-3" />
                        {cameraReady ? 'Restart camera' : 'Start camera'}
                      </button>
                    </div>
                  )}
                  {recordState !== 'idle' && (
                    <div className="timer-pill">
                      <span className="timer-dot" aria-hidden="true"></span>
                      <span className="timer-label" aria-live="polite">
                        {formatDuration(elapsedSec)} /{' '}
                        {formatDuration(MAX_RECORDING_SECONDS)}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {recordError && (
                <Alert variant="destructive">
                  <AlertCircleIcon />
                  <AlertTitle>Camera problem</AlertTitle>
                  <AlertDescription>{recordError}</AlertDescription>
                </Alert>
              )}

              {recordState === 'idle' && cameraReady && (
                <Button
                  type="button"
                  onClick={startRecording}
                  disabled={busy || compressing}
                  className="continue-btn"
                >
                  <Play className="size-6 mr-3" /> Start recording
                </Button>
              )}
              {recordState === 'recording' && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={pauseRecording}
                    className="continue-btn"
                  >
                    Pause
                  </Button>
                  <Button type="button" onClick={stopRecording} className="continue-btn">
                    Stop
                  </Button>
                </>
              )}
              {recordState === 'paused' && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={resumeRecording}
                    className="continue-btn"
                  >
                    Resume
                  </Button>
                  <Button type="button" onClick={stopRecording} className="continue-btn">
                    Stop
                  </Button>
                </>
              )}
              {recordState === 'preview' && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={retakeRecording}
                  disabled={busy || compressing}
                  className="continue-btn"
                >
                  Retake recording
                </Button>
              )}

              <p className="text-size-helper text-muted">
                Recording auto-stops at 4 minutes. Your video stays on this
                device until you confirm upload.
              </p>
            </section>
          )}

          {file && previewUrl && (
            <section className="section">
              <div className="preview-wrap">
                <video
                  className="w-full h-full object-cover"
                  controls
                  playsInline
                  preload="metadata"
                  src={previewUrl}
                  onLoadedMetadata={(event) => {
                    void handleLoadedMetadata(event.currentTarget)
                  }}
                />
              </div>
              <dl className="file-meta">
                <div>
                  <dt className="font-semibold text-muted">File</dt>
                  <dd className="break-all text-ink">{file.name}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-muted">Size</dt>
                  <dd className="text-ink">
                    {formatBytes(file.size)}
                    {sourceFile && sourceFile !== file ? (
                      <span className="text-muted">
                        {' '}
                        (from {formatBytes(sourceFile.size)})
                      </span>
                    ) : null}
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold text-muted">Type</dt>
                  <dd className="text-ink">{file.type || 'unknown'}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-muted">Duration</dt>
                  <dd className="text-ink">
                    {duration ? formatDuration(duration) : 'Loading…'}
                  </dd>
                </div>
              </dl>
            </section>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertCircleIcon />
              <AlertTitle>Upload problem</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {metaError && (
            <Alert variant="destructive">
              <AlertCircleIcon />
              <AlertTitle>Video does not meet limits</AlertTitle>
              <AlertDescription>{metaError}</AlertDescription>
            </Alert>
          )}

          {mustCompress && !metaError && (
            <Alert>
              <AlertCircleIcon />
              <AlertTitle>Compression needed</AlertTitle>
              <AlertDescription>
                Convert this video to MP4 at {formatBytes(MAX_UPLOAD_BYTES)} or
                less before upload.
              </AlertDescription>
            </Alert>
          )}

          {compression && (
            <div className="space-y-2" aria-live="polite">
              <p className="text-sm text-muted">{compression.message}</p>
              {compression.percent !== null && (
                <Progress value={compression.percent} />
              )}
            </div>
          )}

          {compressionSupported === false && mustCompress && (
            <Alert variant="destructive">
              <AlertCircleIcon />
              <AlertTitle>Compression unavailable</AlertTitle>
              <AlertDescription>
                {compressionSupportReason ??
                  'This browser cannot compress video here.'}{' '}
                Use a smaller/shorter file or a supported browser.
              </AlertDescription>
            </Alert>
          )}

          {confirmReady && !metaError && !mustCompress && file && !busy && (
            <Alert>
              <AlertCircleIcon />
              <AlertTitle>Ready to upload</AlertTitle>
              <AlertDescription>
                This will upload {file.name} ({formatBytes(file.size)}). Click
                “Upload video” to continue.
              </AlertDescription>
            </Alert>
          )}

          <div className="upload-actions">
            {file && (
              <Button
                variant="outline"
                onClick={() => {
                  clearSelection()
                  if (mode === 'record') resetRecording()
                }}
                disabled={busy || compressing}
                className="continue-btn"
              >
                Remove video
              </Button>
            )}
            {mustCompress && (
              <Button
                variant="outline"
                onClick={() => void handleCompress()}
                disabled={
                  !file || busy || compressing || compressionSupported === false
                }
                className="continue-btn"
              >
                {compressing ? 'Compressing…' : 'Compress video'}
              </Button>
            )}
            {compressing && (
              <Button
                variant="outline"
                onClick={() => abortRef.current?.abort()}
                className="continue-btn"
              >
                Cancel compression
              </Button>
            )}
            <Button
              onClick={() => void submit()}
              disabled={!canSubmit}
              className={cn(
                'continue-btn',
                !canSubmit ? 'disabled-clay' : '',
              )}
            >
              {busy
                ? 'Uploading…'
                : confirmReady
                  ? 'Upload video'
                  : 'Continue'}
            </Button>
          </div>

          {!canSubmit && continueDisabledReason && (
            <p className="continue-reason">{continueDisabledReason}</p>
          )}

          <div aria-live="polite" className="space-y-2 mt-3">
            <p className="text-sm text-muted">
              {readingMeta ? 'Checking video…' : progressLabel(progress)}
            </p>
            {progress?.phase === 'uploading' && progress.percent !== null && (
              <Progress value={progress.percent} />
            )}
          </div>
        </CardContent>
      </Card>

      <p className="text-xs text-muted leading-relaxed">
        Do not upload private or sensitive video. This is a demo; generated
        recipes may be wrong.
      </p>
    </section>
  )
}