package com.nexa.app.data.session

import android.content.Context
import com.nexa.app.BuildConfig
import com.nexa.app.data.remote.UserDto
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * Signed-in state + server address. Stored in app-private preferences (not readable by other
 * apps, excluded from backup). Tokens are short-lived access JWTs + rotating refresh tokens.
 */
class SessionStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("nexa_session", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    private val _user = MutableStateFlow(readUser())
    val user: StateFlow<UserDto?> = _user

    private val _skipped = MutableStateFlow(prefs.getBoolean(KEY_OFFLINE_ONLY, false))
    /** User chose "continue without an account" — mesh works, cloud waits. */
    val offlineOnly: StateFlow<Boolean> = _skipped

    val accessToken: String? get() = prefs.getString(KEY_ACCESS, null)
    val refreshToken: String? get() = prefs.getString(KEY_REFRESH, null)
    val isSignedIn: Boolean get() = refreshToken != null && _user.value != null

    var apiBaseUrl: String
        get() = prefs.getString(KEY_API, null)?.takeIf { it.isNotBlank() } ?: BuildConfig.API_BASE_URL
        set(value) { prefs.edit().putString(KEY_API, value.trim().trimEnd('/')).apply() }

    fun save(user: UserDto, access: String, refresh: String) {
        prefs.edit()
            .putString(KEY_USER, json.encodeToString(user))
            .putString(KEY_ACCESS, access)
            .putString(KEY_REFRESH, refresh)
            .putBoolean(KEY_OFFLINE_ONLY, false)
            .apply()
        _user.value = user
        _skipped.value = false
    }

    fun updateTokens(access: String, refresh: String) {
        prefs.edit().putString(KEY_ACCESS, access).putString(KEY_REFRESH, refresh).apply()
    }

    fun updateUser(user: UserDto) {
        prefs.edit().putString(KEY_USER, json.encodeToString(user)).apply()
        _user.value = user
    }

    private val _demo = MutableStateFlow(prefs.getBoolean(KEY_DEMO, false))
    /** Sample data is loaded on this phone, so NEXA can be shown with no server. */
    val demoData: StateFlow<Boolean> = _demo

    fun setDemoData(on: Boolean) {
        prefs.edit().putBoolean(KEY_DEMO, on).apply()
        _demo.value = on
    }

    fun continueOffline() {
        prefs.edit().putBoolean(KEY_OFFLINE_ONLY, true).apply()
        _skipped.value = true
    }

    fun clear() {
        prefs.edit().remove(KEY_USER).remove(KEY_ACCESS).remove(KEY_REFRESH).remove(KEY_OFFLINE_ONLY).apply()
        _user.value = null
        _skipped.value = false
    }

    private fun readUser(): UserDto? = prefs.getString(KEY_USER, null)?.let {
        runCatching { json.decodeFromString(UserDto.serializer(), it) }.getOrNull()
    }

    companion object {
        private const val KEY_USER = "user"
        private const val KEY_ACCESS = "access"
        private const val KEY_REFRESH = "refresh"
        private const val KEY_API = "api_base_url"
        private const val KEY_OFFLINE_ONLY = "offline_only"
        private const val KEY_DEMO = "demo_data"
    }
}
