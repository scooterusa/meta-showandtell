/*
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
package com.scooterusa.showandtell

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.webrtc.PeerConnection
import java.io.IOException
import java.util.concurrent.TimeUnit

/** 24 letters and digits, case sensitive. */
val KEY_REGEX = Regex("^[A-Za-z0-9]{24}$")

class Auth(
    val token: String,
    /** Unix seconds. */
    val expiresAt: Long,
    val iceServers: List<PeerConnection.IceServer>,
)

class ApiException(message: String) : Exception(message)

object Api {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS) // WebSockets stay open
        .build()

    /** Accepts "name.workers.dev" as well as the full https:// address. */
    fun normalizeBase(raw: String): String {
        var s = raw.trim().trimEnd('/')
        if (s.isNotEmpty() && !s.startsWith("http://") && !s.startsWith("https://")) s = "https://$s"
        return s
    }

    /** Exchanges the access key for a short-lived session token. The Worker holds the real key. */
    suspend fun authenticate(apiBase: String, key: String): Auth = withContext(Dispatchers.IO) {
        val body = JSONObject().put("key", key).put("role", "host").toString()
            .toRequestBody("application/json".toMediaType())
        val request = Request.Builder().url("$apiBase/api/auth").post(body).build()
        try {
            http.newCall(request).execute().use { res ->
                val text = res.body?.string().orEmpty()
                when {
                    res.isSuccessful -> parseAuth(JSONObject(text))
                    res.code == 401 -> throw ApiException("That access key was not accepted.")
                    res.code == 403 -> throw ApiException(
                        "The server refused this app. Check ALLOWED_ORIGINS on the Worker.",
                    )
                    res.code == 429 -> throw ApiException("Too many wrong keys. Try again later.")
                    text.contains("server_misconfigured") ->
                        throw ApiException("The server has no valid access key configured.")
                    else -> throw ApiException("Server error (${res.code}).")
                }
            }
        } catch (e: IOException) {
            throw ApiException("Could not reach the server. Check the address and your connection.")
        }
    }

    private fun parseAuth(json: JSONObject): Auth {
        val servers = mutableListOf<PeerConnection.IceServer>()
        val arr = json.optJSONArray("iceServers")
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val s = arr.getJSONObject(i)
                val urls = mutableListOf<String>()
                val u = s.opt("urls")
                if (u is String) urls += u
                if (u is org.json.JSONArray) for (j in 0 until u.length()) urls += u.getString(j)
                if (urls.isEmpty()) continue
                val builder = PeerConnection.IceServer.builder(urls)
                if (s.has("username")) builder.setUsername(s.getString("username"))
                if (s.has("credential")) builder.setPassword(s.getString("credential"))
                servers += builder.createIceServer()
            }
        }
        return Auth(json.getString("token"), json.optLong("expiresAt"), servers)
    }
}
