package com.nexa.app.network.nearby

/**
 * What a phone advertises over Nearby: "<key>|<display name>".
 * The key (8 hex chars of the device id) is stable and comparable, so two phones that discover
 * each other can agree on which one initiates the connection. Old MVP phones advertise a bare
 * name; they are treated as having no key.
 */
data class EndpointName(val key: String, val name: String) {
    fun encode(): String = "$key$SEP$name"

    companion object {
        private const val SEP = '|'
        private const val MAX_NAME = 24

        fun local(displayName: String, deviceId: String) = EndpointName(
            key = deviceId.filter { it.isLetterOrDigit() }.take(8).lowercase().ifEmpty { "00000000" },
            name = displayName.replace(SEP, ' ').take(MAX_NAME),
        )

        fun decode(raw: String): EndpointName {
            val i = raw.indexOf(SEP)
            return if (i in 1..16) EndpointName(raw.substring(0, i), raw.substring(i + 1).ifBlank { "Nearby phone" })
            else EndpointName("", raw.ifBlank { "Nearby phone" })
        }

        /**
         * True if the local phone should send the connection request. The phone with the smaller key
         * initiates; a peer without a key (old app) is always contacted by us.
         */
        fun shouldInitiate(local: EndpointName, remote: EndpointName): Boolean =
            remote.key.isEmpty() || local.key < remote.key || (local.key == remote.key && local.name <= remote.name)
    }
}
