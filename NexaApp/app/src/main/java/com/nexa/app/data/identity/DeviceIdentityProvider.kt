package com.nexa.app.data.identity

import android.content.Context
import android.os.Build
import java.util.UUID

/**
 * Generates and persists a unique device/user identity on first launch.
 * Backed by SharedPreferences: survives app restarts and force-closes,
 * only cleared on uninstall or explicit "clear data" -- satisfying the
 * "closing/reopening does not erase identity" requirement.
 */
class DeviceIdentityProvider(context: Context) {
    private val prefs = context.applicationContext
        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    val deviceId: String
    val displayName: String

    init {
        val existingId = prefs.getString(KEY_DEVICE_ID, null)
        val id = existingId ?: UUID.randomUUID().toString()
        if (existingId == null) {
            prefs.edit().putString(KEY_DEVICE_ID, id).apply()
        }
        deviceId = id

        displayName = prefs.getString(KEY_DISPLAY_NAME, null) ?: run {
            val name = "Nexa-${Build.MODEL ?: "Device"}-${id.takeLast(4)}".take(40)
            prefs.edit().putString(KEY_DISPLAY_NAME, name).apply()
            name
        }
    }

    fun setDisplayName(name: String) {
        prefs.edit().putString(KEY_DISPLAY_NAME, name).apply()
    }

    companion object {
        private const val PREFS_NAME = "nexa_identity"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_DISPLAY_NAME = "display_name"
    }
}
