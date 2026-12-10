/*
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
package com.scooterusa.showandtell

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import kotlin.math.min

/**
 * Reconnecting WebSocket to the Worker's signaling room. Same protocol as the web version:
 * the session token travels in the WebSocket subprotocol header, not in the URL.
 */
class SignalingClient(
    private val apiBase: String,
    private val key: String,
    initial: Auth,
    private val scope: CoroutineScope,
    private val onSignal: (JSONObject) -> Unit,
    private val onLinkChange: (String) -> Unit,
    private val onFatalError: (String) -> Unit,
    private val onAuthRefreshed: (Auth) -> Unit,
) {
    @Volatile private var auth: Auth = initial
    @Volatile private var ws: WebSocket? = null
    @Volatile private var stopped = true
    @Volatile private var tokenRejected = false
    private var attempt = 0
    @Volatile private var generation = 0
    private var pingJob: Job? = null
    private var retryJob: Job? = null

    fun start() {
        stopped = false
        onLinkChange("Connecting")
        open()
    }

    fun stop() {
        stopped = true
        generation++
        pingJob?.cancel()
        retryJob?.cancel()
        ws?.close(1000, "stop")
        ws = null
    }

    fun send(obj: JSONObject) {
        ws?.send(obj.toString())
    }

    private fun open() {
        if (stopped) return
        val url = apiBase.replaceFirst("http", "ws") + "/api/ws?role=host"
        val request = okhttp3.Request.Builder()
            .url(url)
            .header("Sec-WebSocket-Protocol", "showandtell.v1, ${auth.token}")
            .build()

        // Each connection attempt gets a number, so late callbacks from an old socket are ignored.
        val gen = ++generation
        ws = Api.http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (gen != generation) return
                attempt = 0
                tokenRejected = false
                onLinkChange("Connected")
                pingJob?.cancel()
                pingJob = scope.launch {
                    while (isActive) {
                        delay(25_000)
                        webSocket.send("ping")
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (gen != generation || text == "pong") return
                val msg = try {
                    JSONObject(text)
                } catch (_: Exception) {
                    return
                }
                if (msg.optString("type") == "error" && msg.optString("code") == "replaced") {
                    stopped = true // another device took over: do not reconnect
                }
                onSignal(msg)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (gen == generation) dropped()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (gen != generation) return
                if (response?.code == 401) tokenRejected = true
                dropped()
            }
        })
    }

    private fun dropped() {
        pingJob?.cancel()
        if (stopped) return
        onLinkChange("Reconnecting")
        val delayMs = min(10_000L, 800L * (1L shl min(attempt, 4))) + (0..400).random()
        attempt++
        retryJob?.cancel()
        retryJob = scope.launch {
            delay(delayMs)
            if (stopped) return@launch
            try {
                val expiring = auth.expiresAt - System.currentTimeMillis() / 1000 < 120
                if (expiring || tokenRejected) {
                    auth = Api.authenticate(apiBase, key)
                    onAuthRefreshed(auth)
                }
                open()
            } catch (e: ApiException) {
                if (e.message?.contains("not accepted") == true) {
                    stopped = true
                    onFatalError(e.message ?: "The access key was rejected.")
                } else {
                    dropped()
                }
            }
        }
    }
}
