/*
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
package com.scooterusa.showandtell

import android.content.Context
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.JavaI420Buffer
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnectionFactory
import org.webrtc.VideoSink
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer
import org.webrtc.VideoFrame as RtcFrame

/** Forwards frames to whatever preview view is currently on screen. */
class ProxySink : VideoSink {
    @Volatile var target: VideoSink? = null
    override fun onFrame(frame: RtcFrame) {
        target?.onFrame(frame)
    }
}

/**
 * WebRTC plumbing: a video track fed by the glasses camera frames and an audio track fed by the
 * phone's microphone (which Android routes to the glasses when they are the active headset).
 */
class RtcEngine(context: Context, egl: EglBase) {
    val factory: PeerConnectionFactory
    private val videoSource: VideoSource
    val videoTrack: VideoTrack
    private val audioSource: AudioSource
    val audioTrack: AudioTrack
    private val audioModule: JavaAudioDeviceModule
    @Volatile private var disposed = false

    init {
        initOnce(context.applicationContext)
        audioModule = JavaAudioDeviceModule.builder(context.applicationContext)
            .setUseHardwareAcousticEchoCanceler(true)
            .setUseHardwareNoiseSuppressor(true)
            .createAudioDeviceModule()
        factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(audioModule)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()

        videoSource = factory.createVideoSource(false)
        videoSource.capturerObserver.onCapturerStarted(true)
        videoTrack = factory.createVideoTrack("glasses-video", videoSource)

        audioSource = factory.createAudioSource(MediaConstraints())
        audioTrack = factory.createAudioTrack("wearer-audio", audioSource)
    }

    /**
     * Copies one tightly packed I420 frame (Y, then U, then V; as delivered by the toolkit) into
     * WebRTC. The glasses SDK owns [src], so the pixels are copied before returning.
     */
    @Synchronized
    fun pushI420(src: ByteBuffer, width: Int, height: Int) {
        if (disposed) return
        val cw = (width + 1) / 2
        val ch = (height + 1) / 2
        val needed = width * height + 2 * cw * ch
        val dup = src.duplicate()
        val base = dup.position()
        if (width <= 0 || height <= 0 || dup.remaining() < needed) return

        val i420 = JavaI420Buffer.allocate(width, height)
        copyPlane(dup, base, width, height, i420.dataY, i420.strideY)
        copyPlane(dup, base + width * height, cw, ch, i420.dataU, i420.strideU)
        copyPlane(dup, base + width * height + cw * ch, cw, ch, i420.dataV, i420.strideV)

        val frame = RtcFrame(i420, 0, System.nanoTime())
        videoSource.capturerObserver.onFrameCaptured(frame)
        frame.release()
    }

    private fun copyPlane(
        src: ByteBuffer,
        offset: Int,
        rowBytes: Int,
        rows: Int,
        dst: ByteBuffer,
        dstStride: Int,
    ) {
        val row = ByteArray(rowBytes)
        for (r in 0 until rows) {
            src.position(offset + r * rowBytes)
            src.get(row, 0, rowBytes)
            dst.position(r * dstStride)
            dst.put(row, 0, rowBytes)
        }
        dst.rewind()
    }

    @Synchronized
    fun dispose() {
        disposed = true
        videoSource.capturerObserver.onCapturerStopped()
        videoTrack.dispose()
        videoSource.dispose()
        audioTrack.dispose()
        audioSource.dispose()
        factory.dispose()
        audioModule.release()
    }

    private companion object {
        private var initialized = false

        @Synchronized
        fun initOnce(appContext: Context) {
            if (initialized) return
            PeerConnectionFactory.initialize(
                PeerConnectionFactory.InitializationOptions.builder(appContext)
                    .createInitializationOptions(),
            )
            initialized = true
        }
    }
}
