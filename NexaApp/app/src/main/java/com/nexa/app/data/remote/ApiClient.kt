package com.nexa.app.data.remote

import com.nexa.app.data.session.SessionStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.serializer
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLEncoder
import java.util.UUID

/** A request reached the server and was refused. `status` 0 never happens here. */
class ApiException(val status: Int, val code: String, message: String) : Exception(message)

/** The server could not be reached at all (offline, wrong URL, timeout). */
class OfflineException(message: String, cause: Throwable? = null) : IOException(message, cause)

/**
 * Tiny HTTP client for the NEXA API (no Retrofit/OkHttp needed). Every response is the
 * `{ success, data | error }` envelope. A 401 on an authenticated call triggers exactly one
 * refresh-token rotation and a retry; if that fails the session is cleared.
 */
class ApiClient(
    private val session: SessionStore,
    private val deviceId: () -> String,
) {
    val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false; encodeDefaults = true }
    private val refreshLock = Mutex()

    suspend inline fun <reified T> get(path: String, auth: Boolean = true): T =
        call("GET", path, null, auth, serializer())

    suspend inline fun <reified T, reified B> post(path: String, body: B, auth: Boolean = true): T =
        call("POST", path, json.encodeToJsonElement(body), auth, serializer())

    suspend inline fun <reified T, reified B> patch(path: String, body: B, auth: Boolean = true): T =
        call("PATCH", path, json.encodeToJsonElement(body), auth, serializer())

    suspend inline fun <reified T> postEmpty(path: String): T =
        call("POST", path, JsonObject(emptyMap()), true, serializer())

    suspend inline fun <reified T> delete(path: String): T =
        call("DELETE", path, null, true, serializer())

    fun q(v: String): String = URLEncoder.encode(v, "UTF-8")

    /**
     * Checks the server address before anyone signs in, and says in plain words what is wrong.
     * Returns null when NEXA answered, otherwise a message the person can act on.
     */
    suspend fun checkServer(): String? = try {
        val r = raw("GET", "/health", null, auth = false)
        val body = r.body.trimStart()
        when {
            r.status == 200 && body.startsWith("{") && body.contains("\"status\"") -> null
            body.startsWith("<") -> "That address answered with a web page, not NEXA. In Codespaces, open the Ports tab and set port 8080 to Public."
            r.status == 401 || r.status == 403 -> "The server refused the connection (HTTP ${r.status}). In Codespaces, set port 8080 to Public."
            else -> "That address is not a NEXA server (HTTP ${r.status})."
        }
    } catch (e: OfflineException) {
        val url = session.apiBaseUrl
        if (url.contains("10.0.2.2")) "This address only works in the Android emulator. Enter your server address, e.g. https://<codespace>-8080.app.github.dev"
        else "Can't reach $url. Check the address, that the server is running, and that the phone has internet."
    }

    suspend fun <T> call(method: String, path: String, body: JsonElement?, auth: Boolean, de: KSerializer<T>): T {
        val first = raw(method, path, body?.let { json.encodeToString(JsonElement.serializer(), it) }, auth)
        val res = if (first.status == 401 && auth && session.refreshToken != null) {
            if (refresh()) raw(method, path, body?.let { json.encodeToString(JsonElement.serializer(), it) }, auth) else first
        } else first
        return unwrap(res, de)
    }

    /** Multipart upload of one image. Returns the absolute URL to store on a post. */
    suspend fun uploadImage(bytes: ByteArray, mime: String, filename: String): MediaDto = withContext(Dispatchers.IO) {
        val boundary = "nexa-" + UUID.randomUUID()
        val head = "--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"$filename\"\r\nContent-Type: $mime\r\n\r\n"
        val tail = "\r\n--$boundary--\r\n"
        val payload = head.toByteArray() + bytes + tail.toByteArray()
        suspend fun send(): RawResponse = open("POST", "/api/v1/media", true).run {
            setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
            doOutput = true
            setFixedLengthStreamingMode(payload.size)
            execute(this, payload)
        }
        var r = send()
        if (r.status == 401 && refresh()) r = send()
        val media = unwrap(r, MediaDto.serializer())
        // server may not know its public URL; resolve relative paths against our base URL
        if (media.url.startsWith("http")) media else media.copy(url = session.apiBaseUrl + media.path)
    }

    private suspend fun refresh(): Boolean = refreshLock.withLock {
        val token = session.refreshToken ?: return@withLock false
        val r = raw("POST", "/api/v1/auth/refresh", json.encodeToString(RefreshReq.serializer(), RefreshReq(token)), false)
        if (r.status == 200) {
            val s = unwrap(r, SessionDto.serializer())
            session.updateTokens(s.accessToken, s.refreshToken)
            session.updateUser(s.user)
            true
        } else {
            if (r.status == 401) session.clear()
            false
        }
    }

    class RawResponse(val status: Int, val body: String)

    private fun open(method: String, path: String, auth: Boolean): HttpURLConnection {
        val url = URL(session.apiBaseUrl.trimEnd('/') + path)
        return (url.openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 8_000
            readTimeout = 15_000
            setRequestProperty("Accept", "application/json")
            setRequestProperty("X-Device-Id", deviceId())
            if (auth) session.accessToken?.let { setRequestProperty("Authorization", "Bearer $it") }
        }
    }

    private suspend fun raw(method: String, path: String, body: String?, auth: Boolean): RawResponse = withContext(Dispatchers.IO) {
        val conn = open(method, path, auth)
        val bytes = body?.toByteArray(Charsets.UTF_8)
        if (bytes != null) {
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            conn.setFixedLengthStreamingMode(bytes.size)
        }
        execute(conn, bytes)
    }

    private fun execute(conn: HttpURLConnection, bytes: ByteArray?): RawResponse = try {
        if (bytes != null) conn.outputStream.use { it.write(bytes) }
        val status = conn.responseCode
        val stream = if (status >= 400) conn.errorStream else conn.inputStream
        RawResponse(status, stream?.bufferedReader()?.use { it.readText() } ?: "")
    } catch (e: SocketTimeoutException) {
        throw OfflineException("The server took too long to answer", e)
    } catch (e: IOException) {
        throw OfflineException("Can't reach the NEXA server", e)
    } finally {
        conn.disconnect()
    }

    private fun <T> unwrap(r: RawResponse, de: KSerializer<T>): T {
        val root = runCatching { json.parseToJsonElement(r.body).jsonObject }.getOrNull()
            ?: throw ApiException(r.status, "BAD_RESPONSE", "Unexpected response from server (HTTP ${r.status})")
        val ok = root["success"]?.jsonPrimitive?.booleanOrNull == true
        if (!ok || r.status >= 400) {
            val err = root["error"]?.jsonObject
            throw ApiException(
                r.status,
                err?.get("code")?.jsonPrimitive?.contentOrNull ?: "ERROR",
                err?.get("message")?.jsonPrimitive?.contentOrNull ?: "Request failed (HTTP ${r.status})",
            )
        }
        return json.decodeFromJsonElement(de, root["data"] ?: JsonNull)
    }
}

/** Human message for any failure, suitable for a snackbar. */
fun Throwable.friendly(): String = when (this) {
    is OfflineException -> "You're offline — saved on this phone and will sync later."
    is ApiException -> message ?: "Something went wrong"
    else -> message ?: "Something went wrong"
}
