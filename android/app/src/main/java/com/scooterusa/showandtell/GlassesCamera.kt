/*
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
package com.scooterusa.showandtell

import com.meta.wearable.dat.camera.Camera
import com.meta.wearable.dat.camera.addCamera
import com.meta.wearable.dat.camera.types.*
import com.meta.wearable.dat.core.Wearables
import com.meta.wearable.dat.core.selectors.AutoDeviceSelector
import com.meta.wearable.dat.core.session.DeviceSession
import com.meta.wearable.dat.core.session.DeviceSessionState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import java.nio.ByteBuffer

/**
 * Connects to the paired glasses through the Meta Wearables Device Access Toolkit and hands every
 * decoded camera frame to [onFrame].
 */
class GlassesCamera(
    private val scope: CoroutineScope,
    private val quality: String,
    private val frameRate: Int,
    private val onFrame: (ByteBuffer, Int, Int) -> Unit,
    private val onStatus: (String) -> Unit,
    private val onFatal: (String) -> Unit,
    private val onFirstFrame: () -> Unit,
) {
    private var session: DeviceSession? = null
    private var camera: Camera? = null
    private val jobs = mutableListOf<Job>()
    @Volatile private var sawFrame = false

    fun start() {
        onStatus("Looking for glasses")
        Wearables.createSession(AutoDeviceSelector()).fold(
            onSuccess = { created ->
                session = created
                jobs += scope.launch {
                    created.errors.collect { onFatal("Glasses session error: ${it.description}") }
                }
                jobs += scope.launch {
                    created.state.collect { state ->
                        onStatus("Glasses: ${state.name.lowercase()}")
                        if (state == DeviceSessionState.STARTED) attachCamera(created)
                        if (state == DeviceSessionState.STOPPED) onFatal("The glasses session ended.")
                    }
                }
                // Fire-and-forget: failures arrive on session.errors.
                created.start()
            },
            onFailure = { error, _ ->
                onFatal(
                    "Could not reach the glasses: ${error.description}. " +
                        "Check that they are on, paired, and Developer Mode is enabled in Meta AI.",
                )
            },
        )
    }

    private fun attachCamera(active: DeviceSession) {
        if (camera != null) return
        active.addCamera(
            StreamConfiguration(
                videoQuality = when (quality) {
                    "LOW" -> VideoQuality.LOW
                    "MEDIUM" -> VideoQuality.MEDIUM
                    else -> VideoQuality.HIGH
                },
                frameRate = frameRate,
            ),
        ).fold(
            onSuccess = { added ->
                camera = added
                // Collect before starting so no early frames or errors are missed.
                jobs += scope.launch {
                    added.stream.errorStream.collect { error ->
                        onStatus("Camera: ${error.description}")
                    }
                }
                jobs += scope.launch {
                    added.stream.state.collect { state -> onStatus("Camera: ${state.name.lowercase()}") }
                }
                jobs += scope.launch(Dispatchers.Default) {
                    added.stream.videoStream.collect { frame ->
                        if (frame.isCompressed) return@collect
                        if (!sawFrame) {
                            sawFrame = true
                            onFirstFrame()
                        }
                        onFrame(frame.buffer, frame.width, frame.height)
                    }
                }
                added.stream.start().onFailure { error, _ ->
                    onFatal("Could not start the glasses camera: ${error.description}")
                }
            },
            onFailure = { error, _ -> onFatal("Could not add the camera: ${error.description}") },
        )
    }

    fun stop() {
        jobs.forEach { it.cancel() }
        jobs.clear()
        try {
            camera?.stop()
            session?.stop()
        } catch (_: Exception) {
            // best effort on shutdown
        }
        camera = null
        session = null
        sawFrame = false
    }
}
