import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'
import {
  MAX_DURATION_SECONDS,
  MAX_UPLOAD_BYTES,
  TARGET_AUDIO_BITRATE,
  TARGET_FPS,
  TARGET_HEIGHT,
  TARGET_VIDEO_BITRATE,
  formatBytes,
} from './limits'

export type CompressionProgress = {
  phase: 'checking' | 'compressing' | 'done' | 'canceled'
  percent: number | null
  message: string
}

export type CompressionResult = {
  file: File
  skipped: boolean
  reason?: string
  originalBytes: number
  outputBytes: number
}

export type CompressOptions = {
  signal?: AbortSignal
  onProgress?: (progress: CompressionProgress) => void
}

function outputName(name: string) {
  return name.replace(/\.[^.]+$/, '') + '.compressed.mp4'
}

export async function canCompressInBrowser(): Promise<{
  ok: boolean
  reason?: string
}> {
  if (
    typeof VideoEncoder === 'undefined' ||
    typeof AudioEncoder === 'undefined'
  ) {
    return {
      ok: false,
      reason: 'This browser does not support WebCodecs video compression.',
    }
  }
  const [videoOk, audioOk] = await Promise.all([
    canEncodeVideo('avc', {
      width: 1280,
      height: 720,
      bitrate: TARGET_VIDEO_BITRATE,
    }),
    canEncodeAudio('aac', {
      numberOfChannels: 2,
      sampleRate: 48000,
      bitrate: TARGET_AUDIO_BITRATE,
    }),
  ])
  if (!videoOk || !audioOk) {
    return {
      ok: false,
      reason: 'This browser cannot encode H.264/AAC MP4 for compression.',
    }
  }
  return { ok: true }
}

function isAlreadySmallEnough(file: File) {
  return file.type === 'video/mp4' && file.size <= MAX_UPLOAD_BYTES
}

export async function compressVideoFile(
  file: File,
  options: CompressOptions = {},
): Promise<CompressionResult> {
  const { signal, onProgress } = options
  onProgress?.({
    phase: 'checking',
    percent: null,
    message: 'Checking video...',
  })

  if (signal?.aborted) {
    return {
      file,
      skipped: true,
      reason: 'Compression canceled.',
      originalBytes: file.size,
      outputBytes: file.size,
    }
  }

  // Fast skip: already under cap and mp4. (Deep codec check is expensive; upload validation still applies.)
  if (isAlreadySmallEnough(file)) {
    onProgress?.({
      phase: 'done',
      percent: 100,
      message: 'Video already meets size limit.',
    })
    return {
      file,
      skipped: true,
      reason: 'Already within upload limit.',
      originalBytes: file.size,
      outputBytes: file.size,
    }
  }

  const support = await canCompressInBrowser()
  if (!support.ok) {
    throw new Error(
      support.reason ?? 'Compression is not supported in this browser.',
    )
  }

  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  })
  try {
    const duration = await input.computeDuration()
    if (duration > MAX_DURATION_SECONDS + 0.5) {
      throw new Error(
        `Video is too long for Andaaz Se (${Math.round(duration)}s). Maximum is ${MAX_DURATION_SECONDS / 60} minutes.`,
      )
    }

    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target: new BufferTarget(),
    })
    const conversion = await Conversion.init({
      input,
      output,
      video: {
        codec: 'avc',
        bitrate: TARGET_VIDEO_BITRATE,
        height: TARGET_HEIGHT,
        fit: 'contain',
        frameRate: TARGET_FPS,
        forceTranscode: true,
      },
      audio: {
        codec: 'aac',
        bitrate: TARGET_AUDIO_BITRATE,
        sampleRate: 48000,
        numberOfChannels: 2,
        forceTranscode: true,
      },
    })

    if (!conversion.isValid) {
      const reason =
        conversion.discardedTracks.map((t) => t.reason).join('; ') ||
        'Conversion is not valid for this file.'
      throw new Error(`Cannot compress this video: ${reason}`)
    }

    let canceled = false
    const onAbort = () => {
      canceled = true
      void conversion.cancel()
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    conversion.onProgress = (progress) => {
      onProgress?.({
        phase: 'compressing',
        percent: Math.max(0, Math.min(100, Math.round(progress * 100))),
        message: `Compressing video... ${Math.round(progress * 100)}%`,
      })
    }

    try {
      await conversion.execute()
    } catch (error) {
      if (canceled || signal?.aborted) {
        onProgress?.({
          phase: 'canceled',
          percent: null,
          message: 'Compression canceled.',
        })
        throw new Error('Compression canceled.', { cause: error })
      }
      throw error
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }

    const buffer = output.target.buffer
    if (!buffer) throw new Error('Compression finished but produced no output.')

    const outFile = new File([buffer], outputName(file.name), {
      type: 'video/mp4',
      lastModified: Date.now(),
    })
    if (outFile.size > MAX_UPLOAD_BYTES) {
      throw new Error(
        `Compressed file is still ${formatBytes(outFile.size)} (max ${formatBytes(MAX_UPLOAD_BYTES)}). Record a shorter clip or lower detail.`,
      )
    }

    onProgress?.({
      phase: 'done',
      percent: 100,
      message: `Compressed to ${formatBytes(outFile.size)}.`,
    })
    return {
      file: outFile,
      skipped: false,
      originalBytes: file.size,
      outputBytes: outFile.size,
    }
  } finally {
    input.dispose()
  }
}
