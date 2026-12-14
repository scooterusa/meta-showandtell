/*
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
package com.scooterusa.showandtell

import android.app.Application
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.json.JSONObject
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.RtpParameters
import org.webrtc.RtpTransceiver
import org.webrtc.SessionDescription
import org.webrtc.SdpObserver
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

enum class Phase { IDLE, STARTING, LIVE, ERROR }

data class ShareState(
    val phase: Phase = Phase.IDLE,
    val link: String = "Offline",
    val glasses: String = "Not started",
    val viewers: Int = 0,
    val micMuted: Boolean = false,
    val receivingVideo: Boolean = false,
    val glassesVideo: String = "waiting",
    val sendVideo: String = "waiting",
    val audioNote: String? = null,
    val error: String? = null,
)

private abstract class SdpObs : SdpObserver {
    override fun onCreateSuccess(desc: SessionDescription?) {}
    override fun onSetSuccess() {}
    override fun onCreateFailure(error: String?) {}
    override fun onSetFailure(error: String?) {}
}

private class Peer(val id: String, val pc: PeerConnection) {
    val pending = mutableListOf<IceCandidate>()
    @Volatile var remoteSet = false
}

private const val MAX_VIDEO_BITRATE_BPS = 4_000_000
private const val MIN_VIDEO_BITRATE_BPS = 800_000

/**
 * Runs one sharing session: the glasses camera, the WebRTC connections to each viewer, and the
 * link to the Worker. The signaling messages are identical to the web page's, so the existing
 * viewer page works unchanged.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ShareController(private val app: Application) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val serial = Dispatchers.Default.limitedParallelism(1)

    private val _state = MutableStateFlow(ShareState())
    val state: StateFlow<ShareState> = _state.asStateFlow()

    val eglBase: EglBase by lazy { EglBase.create() }
    val preview = ProxySink()

    private var engine: RtcEngine? = null
    private var signaling: SignalingClient? = null
    private var glasses: GlassesCamera? = null
    private var iceServers: List<PeerConnection.IceServer> = emptyList()
    private val peers = ConcurrentHashMap<String, Peer>()
    private var job: Job? = null
    private var statsJob: Job? = null
    private val frameCount = AtomicInteger(0)
    @Volatile private var lastW = 0
    @Volatile private var lastH = 0
    private var routedAudio = false

    fun start(apiBaseRaw: String, key: String, useGlassesAudio: Boolean, quality: String, frameRate: Int) {
        val phase = _state.value.phase
        if (phase == Phase.STARTING || phase == Phase.LIVE) return
        val apiBase = Api.normalizeBase(apiBaseRaw)
        _state.value = ShareState(phase = Phase.STARTING, link = "Connecting")

        job = scope.launch {
            try {
                val auth = Api.authenticate(apiBase, key)
                iceServers = auth.iceServers

                val rtc = RtcEngine(app, eglBase)
                engine = rtc
                rtc.videoTrack.addSink(preview)

                val note = if (useGlassesAudio) {
                    routedAudio = true
                    if (AudioRouting.routeToBluetooth(app)) "Audio: glasses"
                    else "Audio: phone (no glasses headset found)"
                } else {
                    "Audio: phone"
                }
                _state.update { it.copy(audioNote = note) }

                val cam = GlassesCamera(
                    scope = scope,
                    quality = quality,
                    frameRate = frameRate,
                    onFrame = { buf, w, h ->
                        frameCount.incrementAndGet()
                        lastW = w
                        lastH = h
                        rtc.pushI420(buf, w, h)
                    },
                    onStatus = { text -> _state.update { it.copy(glasses = text) } },
                    onFatal = { message -> fail(message) },
                    onFirstFrame = { _state.update { it.copy(receivingVideo = true) } },
                )
                glasses = cam
                // The toolkit is called from the main thread, as in Meta's samples.
                kotlinx.coroutines.withContext(Dispatchers.Main) { cam.start() }

                val sig = SignalingClient(
                    apiBase = apiBase,
                    key = key,
                    initial = auth,
                    scope = scope,
                    onSignal = { msg -> scope.launch(serial) { handle(msg) } },
                    onLinkChange = { link -> onLink(link) },
                    onFatalError = { message -> fail(message) },
                    onAuthRefreshed = { fresh -> iceServers = fresh.iceServers },
                )
                signaling = sig
                sig.start()
                _state.update { it.copy(phase = Phase.LIVE) }
                startStats()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: ApiException) {
                fail(e.message ?: "Could not start sharing.")
            } catch (e: Exception) {
                fail("Could not start sharing: ${e.message}")
            }
        }
    }

    fun stop() {
        teardown()
        _state.value = ShareState()
    }

    fun toggleMic() {
        val rtc = engine ?: return
        val muted = !_state.value.micMuted
        rtc.audioTrack.setEnabled(!muted)
        _state.update { it.copy(micMuted = muted) }
        sendState()
    }

    /* ------------------------------------------------------------ internals */

    private fun fail(message: String) {
        teardown()
        _state.value = ShareState(phase = Phase.ERROR, error = message)
    }

    @Synchronized
    private fun teardown() {
        job?.cancel()
        job = null
        statsJob?.cancel()
        statsJob = null
        signaling?.stop()
        signaling = null
        val cam = glasses
        glasses = null
        if (cam != null) scope.launch(Dispatchers.Main) { cam.stop() }
        closeAllPeers()
        engine?.let {
            it.videoTrack.removeSink(preview)
            it.dispose()
        }
        engine = null
        if (routedAudio) {
            AudioRouting.reset(app)
            routedAudio = false
        }
    }

    /** Every 2 seconds: what the glasses deliver, and what actually goes out to the viewer. */
    private fun startStats() {
        statsJob?.cancel()
        frameCount.set(0)
        statsJob = scope.launch {
            while (true) {
                kotlinx.coroutines.delay(2000)
                val fps = frameCount.getAndSet(0) / 2
                val w = lastW
                val h = lastH
                _state.update {
                    it.copy(glassesVideo = if (w > 0) "${w}x$h at $fps fps" else "no frames yet")
                }
                pollSendStats()
            }
        }
    }

    private fun pollSendStats() {
        val peer = peers.values.firstOrNull {
            it.pc.connectionState() == PeerConnection.PeerConnectionState.CONNECTED
        } ?: return
        peer.pc.getStats { report ->
            val video = report.statsMap.values.firstOrNull {
                it.type == "outbound-rtp" && it.members["kind"] == "video"
            } ?: return@getStats
            val w = (video.members["frameWidth"] as? Number)?.toInt() ?: 0
            val h = (video.members["frameHeight"] as? Number)?.toInt() ?: 0
            val fps = (video.members["framesPerSecond"] as? Number)?.toInt() ?: 0
            val limit = video.members["qualityLimitationReason"] as? String ?: "none"
            _state.update { it.copy(sendVideo = "${w}x$h at $fps fps (limited by: $limit)") }
        }
    }

    private fun onLink(link: String) {
        _state.update { it.copy(link = link) }
        if (link == "Reconnecting") scope.launch(serial) { closeAllPeers() }
    }

    private fun handle(msg: JSONObject) {
        when (msg.optString("type")) {
            "hello" -> {
                closeAllPeers()
                val viewers = msg.optJSONArray("viewers")
                if (viewers != null) for (i in 0 until viewers.length()) createPeer(viewers.getString(i))
                sendState()
            }
            "peer-joined" -> createPeer(msg.getString("id"))
            "peer-left" -> closePeer(msg.getString("id"))
            "signal" -> onSignalFrom(msg.getString("from"), msg.getJSONObject("data"))
            "error" -> if (msg.optString("code") == "replaced") {
                fail("Sharing was started on another device.")
            }
        }
    }

    private fun sendState() {
        val data = JSONObject().put("micMuted", _state.value.micMuted)
        signaling?.send(JSONObject().put("type", "state").put("data", data))
    }

    private fun sendSignal(to: String, data: JSONObject) {
        signaling?.send(JSONObject().put("type", "signal").put("to", to).put("data", data))
    }

    private fun createPeer(id: String) {
        val rtc = engine ?: return
        if (peers.containsKey(id)) return

        val config = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        val observer = object : PeerConnection.Observer {
            override fun onIceCandidate(c: IceCandidate) {
                val cand = JSONObject()
                    .put("candidate", c.sdp)
                    .put("sdpMid", c.sdpMid)
                    .put("sdpMLineIndex", c.sdpMLineIndex)
                sendSignal(id, JSONObject().put("candidate", cand))
            }

            override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
                scope.launch(serial) {
                    when (newState) {
                        PeerConnection.PeerConnectionState.FAILED,
                        PeerConnection.PeerConnectionState.CLOSED -> closePeer(id)
                        else -> refreshViewers()
                    }
                }
            }

            override fun onSignalingChange(s: PeerConnection.SignalingState?) {}
            override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) {}
            override fun onIceConnectionReceivingChange(receiving: Boolean) {}
            override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) {}
            override fun onIceCandidatesRemoved(c: Array<out IceCandidate>?) {}
            override fun onAddStream(s: MediaStream?) {}
            override fun onRemoveStream(s: MediaStream?) {}
            override fun onDataChannel(dc: org.webrtc.DataChannel?) {}
            override fun onRenegotiationNeeded() {}
        }
        val pc = rtc.factory.createPeerConnection(config, observer) ?: return

        val streamIds = listOf("glasses")
        val videoTx = pc.addTransceiver(
            rtc.videoTrack,
            RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, streamIds),
        )
        // Sendrecv audio: the viewer can talk back, and WebRTC plays their voice automatically.
        pc.addTrack(rtc.audioTrack, streamIds)
        peers[id] = Peer(id, pc)

        pc.createOffer(object : SdpObs() {
            override fun onCreateSuccess(desc: SessionDescription?) {
                if (desc == null) return closePeer(id)
                pc.setLocalDescription(object : SdpObs() {
                    override fun onSetSuccess() {
                        val sdp = JSONObject().put("type", "offer").put("sdp", desc.description)
                        sendSignal(id, JSONObject().put("sdp", sdp))
                        limitBitrate(videoTx)
                    }

                    override fun onSetFailure(error: String?) = closePeer(id)
                }, desc)
            }

            override fun onCreateFailure(error: String?) = closePeer(id)
        }, MediaConstraints())
    }

    private fun limitBitrate(tx: RtpTransceiver) {
        try {
            val params = tx.sender.parameters
            if (params.encodings.isNotEmpty()) {
                params.encodings[0].maxBitrateBps = MAX_VIDEO_BITRATE_BPS
                params.encodings[0].minBitrateBps = MIN_VIDEO_BITRATE_BPS
                // Keep the picture sharp and let the frame rate drop first when the network is tight.
                params.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
                tx.sender.setParameters(params)
            }
        } catch (_: Exception) {
            // optional tuning
        }
    }

    private fun onSignalFrom(from: String, data: JSONObject) {
        val peer = peers[from] ?: return
        val sdp = data.optJSONObject("sdp")
        val cand = data.optJSONObject("candidate")
        if (sdp != null && sdp.optString("type") == "answer") {
            val answer = SessionDescription(SessionDescription.Type.ANSWER, sdp.getString("sdp"))
            peer.pc.setRemoteDescription(object : SdpObs() {
                override fun onSetSuccess() {
                    peer.remoteSet = true
                    synchronized(peer.pending) {
                        peer.pending.forEach { peer.pc.addIceCandidate(it) }
                        peer.pending.clear()
                    }
                }
            }, answer)
        } else if (cand != null) {
            val mid = if (cand.isNull("sdpMid")) null else cand.getString("sdpMid")
            val ice = IceCandidate(mid, cand.optInt("sdpMLineIndex"), cand.getString("candidate"))
            if (peer.remoteSet) peer.pc.addIceCandidate(ice)
            else synchronized(peer.pending) { peer.pending += ice }
        }
    }

    private fun closePeer(id: String) {
        val peer = peers.remove(id) ?: return
        try {
            peer.pc.close()
            peer.pc.dispose()
        } catch (_: Exception) {
        }
        refreshViewers()
    }

    private fun closeAllPeers() {
        peers.keys.toList().forEach { closePeer(it) }
        _state.update { it.copy(viewers = 0) }
    }

    private fun refreshViewers() {
        val n = peers.values.count {
            it.pc.connectionState() == PeerConnection.PeerConnectionState.CONNECTED
        }
        _state.update { if (it.viewers == n) it else it.copy(viewers = n) }
    }
}
