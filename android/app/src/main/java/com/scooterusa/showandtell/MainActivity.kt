/*
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
package com.scooterusa.showandtell

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.lifecycleScope
import com.meta.wearable.dat.core.Wearables
import com.meta.wearable.dat.core.types.*
import kotlinx.coroutines.launch
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer

class MainActivity : ComponentActivity() {
    private val controller get() = (application as ShowAndTellApp).controller
    private val prefs by lazy { getSharedPreferences("settings", MODE_PRIVATE) }

    private var cameraStatus by mutableStateOf<PermissionStatus?>(null)
    private var notice by mutableStateOf<String?>(null)
    private var statusDetail by mutableStateOf("not checked yet")
    private var sdkReady by mutableStateOf(false)
    private var sdkInitStarted = false
    private var pendingStart: (() -> Unit)? = null

    private val glassesPermissionLauncher =
        registerForActivityResult(Wearables.RequestPermissionContract()) { result ->
            result
                .onSuccess {
                    cameraStatus = it
                    statusDetail = "after prompt: $it"
                }
                .onFailure { error, _ ->
                    statusDetail = "prompt error: ${error.description}"
                    notice = error.description
                }
        }

    private val startupPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            initSdkIfPermitted()
        }

    private val androidPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
            if (grants[Manifest.permission.RECORD_AUDIO] == true || hasPermission(Manifest.permission.RECORD_AUDIO)) {
                pendingStart?.invoke()
            } else {
                notice = "Microphone permission is needed so you can talk with the viewer."
            }
            pendingStart = null
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(colorScheme = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()) {
                Surface(modifier = Modifier.fillMaxSize()) { Screen() }
            }
        }
        requestStartupPermissions()
    }

    /**
     * Meta's toolkit must be started only AFTER the Bluetooth ("Nearby devices") permission is
     * granted; otherwise it never connects to the glasses. So ask first, then initialize.
     */
    private fun requestStartupPermissions() {
        val needed = buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(Manifest.permission.BLUETOOTH_CONNECT)
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(Manifest.permission.POST_NOTIFICATIONS)
        }
        val missing = needed.filterNot { hasPermission(it) }
        if (missing.isEmpty()) initSdkIfPermitted() else startupPermissionLauncher.launch(missing.toTypedArray())
    }

    private fun initSdkIfPermitted() {
        if (sdkInitStarted) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            !hasPermission(Manifest.permission.BLUETOOTH_CONNECT)
        ) {
            notice = "Allow \"Nearby devices\" (Bluetooth) so the app can talk to your glasses."
            return
        }
        sdkInitStarted = true
        var failed = false
        Wearables.initialize(application).onFailure { error, _ ->
            failed = true
            notice = "Could not start the glasses toolkit: ${error.description}"
        }
        if (failed) {
            sdkInitStarted = false
            return
        }
        notice = null
        sdkReady = true
        refreshCameraStatus()
    }

    override fun onResume() {
        super.onResume()
        if (sdkReady) refreshCameraStatus()
    }

    private fun hasPermission(p: String) =
        checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    private fun refreshCameraStatus() {
        lifecycleScope.launch {
            Wearables.checkPermissionStatus(Permission.CAMERA)
                .onSuccess {
                    cameraStatus = it
                    statusDetail = "check: $it"
                }
                .onFailure { error, _ ->
                    cameraStatus = null
                    statusDetail = "check error: ${error.description}"
                }
        }
    }

    private fun beginSharing(apiBase: String, key: String, glassesAudio: Boolean, quality: String, frameRate: Int) {
        val start: () -> Unit = {
            controller.start(apiBase, key, glassesAudio, quality, frameRate)
            startForegroundService(Intent(this, ShareService::class.java))
        }
        val needed = buildList {
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(Manifest.permission.BLUETOOTH_CONNECT)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(Manifest.permission.POST_NOTIFICATIONS)
        }
        val missing = needed.filterNot { hasPermission(it) }
        if (missing.isEmpty()) {
            start()
        } else {
            pendingStart = start
            androidPermissionLauncher.launch(missing.toTypedArray())
        }
    }

    @Composable
    private fun Screen() {
        if (sdkReady) MainScreen() else PermissionGate()
    }

    @Composable
    private fun PermissionGate() {
        Column(
            modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Show and Tell", style = MaterialTheme.typography.headlineMedium)
            Text(
                "To find your glasses, this app needs the \"Nearby devices\" (Bluetooth) permission.",
            )
            Button(onClick = { requestStartupPermissions() }, modifier = Modifier.fillMaxWidth()) {
                Text("Allow permissions")
            }
            notice?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }

    @Composable
    private fun MainScreen() {
        val share by controller.state.collectAsState()
        val registration by Wearables.registrationState.collectAsState()

        var apiBase by remember { mutableStateOf(prefs.getString("api", "") ?: "") }
        var key by remember { mutableStateOf(prefs.getString("key", "") ?: "") }
        var glassesAudio by remember { mutableStateOf(prefs.getBoolean("glassesAudio", true)) }
        var quality by remember { mutableStateOf(prefs.getString("quality", "MEDIUM") ?: "MEDIUM") }
        var frameRate by remember { mutableStateOf(prefs.getInt("fps", 30)) }

        val registered = registration == RegistrationState.REGISTERED
        val cameraGranted = cameraStatus == PermissionStatus.Granted
        val keyOk = KEY_REGEX.matches(key)
        val sharing = share.phase == Phase.STARTING || share.phase == Phase.LIVE

        Column(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Show and Tell", style = MaterialTheme.typography.headlineMedium)
            Text(
                "Streams what your Meta glasses see to the viewer link, with two-way audio.",
                style = MaterialTheme.typography.bodyMedium,
            )

            OutlinedTextField(
                value = apiBase,
                onValueChange = { apiBase = it },
                label = { Text("Worker address") },
                placeholder = { Text("https://your-worker.your-name.workers.dev") },
                singleLine = true,
                enabled = !sharing,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = key,
                onValueChange = { v -> key = v.filter { it.isLetterOrDigit() && it.code < 128 }.take(24) },
                label = { Text("Access key (24 letters and numbers)") },
                supportingText = { Text(if (keyOk) "Key format looks right" else "${key.length}/24") },
                singleLine = true,
                enabled = !sharing,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                modifier = Modifier.fillMaxWidth(),
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Switch(checked = glassesAudio, onCheckedChange = { glassesAudio = it }, enabled = !sharing)
                Text("Use the glasses' microphone and speakers")
            }

            Text("Video quality from the glasses", style = MaterialTheme.typography.labelLarge)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("LOW", "MEDIUM", "HIGH").forEach { q ->
                    val label = q.lowercase().replaceFirstChar { it.uppercase() }
                    if (q == quality) {
                        Button(onClick = {}, enabled = !sharing) { Text(label) }
                    } else {
                        OutlinedButton(onClick = { quality = q }, enabled = !sharing) { Text(label) }
                    }
                }
            }

            Text("Frame rate", style = MaterialTheme.typography.labelLarge)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(15, 24, 30).forEach { f ->
                    if (f == frameRate) {
                        Button(onClick = {}, enabled = !sharing) { Text("$f fps") }
                    } else {
                        OutlinedButton(onClick = { frameRate = f }, enabled = !sharing) { Text("$f fps") }
                    }
                }
            }
            Text(
                "The glasses send video over Bluetooth, which has limited room. If the frame rate " +
                    "is low, pick a lower quality. Lower quality uses less Bluetooth and keeps more frames.",
                style = MaterialTheme.typography.bodySmall,
            )

            if (!registered) {
                Text("Step 1: connect this app to your glasses through the Meta AI app.")
                Button(onClick = { Wearables.startRegistration(this@MainActivity) }, modifier = Modifier.fillMaxWidth()) {
                    Text("Connect glasses")
                }
            } else if (!cameraGranted) {
                Text("Step 2: allow this app to use the glasses camera.")
                Text("Camera permission: $statusDetail", style = MaterialTheme.typography.bodySmall)
                OutlinedButton(onClick = { refreshCameraStatus() }, modifier = Modifier.fillMaxWidth()) {
                    Text("Check again")
                }
                Button(
                    onClick = { glassesPermissionLauncher.launch(Permission.CAMERA) },
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Allow glasses camera") }
            } else {
                Button(
                    onClick = {
                        if (sharing) {
                            controller.stop()
                            stopService(Intent(this@MainActivity, ShareService::class.java))
                        } else {
                            prefs.edit()
                                .putString("api", apiBase)
                                .putString("key", key)
                                .putBoolean("glassesAudio", glassesAudio)
                                .putString("quality", quality)
                                .putInt("fps", frameRate)
                                .apply()
                            notice = null
                            beginSharing(apiBase, key, glassesAudio, quality, frameRate)
                        }
                    },
                    enabled = sharing || (keyOk && apiBase.isNotBlank()),
                    modifier = Modifier.fillMaxWidth(),
                ) { Text(if (sharing) "Stop sharing" else "Start sharing") }

                if (share.phase == Phase.LIVE) {
                    OutlinedButton(onClick = { controller.toggleMic() }, modifier = Modifier.fillMaxWidth()) {
                        Text(if (share.micMuted) "Unmute my microphone" else "Mute my microphone")
                    }
                }
            }

            (share.error ?: notice)?.let {
                Text(it, color = MaterialTheme.colorScheme.error)
            }

            if (sharing) {
                Text("Server link: ${share.link}")
                Text("Glasses: ${share.glasses}")
                Text("From glasses: ${share.glassesVideo}")
                Text("Sent to viewer: ${share.sendVideo}")
                Text("Viewers watching: ${share.viewers}")
                share.audioNote?.let { Text(it) }
                if (share.micMuted) Text("Your microphone is muted")

                AndroidView(
                    factory = { ctx ->
                        SurfaceViewRenderer(ctx).apply {
                            init(controller.eglBase.eglBaseContext, null)
                            setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FIT)
                            setEnableHardwareScaler(true)
                            controller.preview.target = this
                        }
                    },
                    onRelease = {
                        controller.preview.target = null
                        it.release()
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(260.dp),
                )
            }

            Text(
                "Anyone with your viewer link and key can watch while you share. " +
                    "Sharing stops when you tap Stop sharing.",
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}
