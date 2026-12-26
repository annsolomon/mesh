package com.nexa.app.network.nearby

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EndpointNameTest {
    private val a = EndpointName.local("Nexa-Pixel 7-1a2b", "0f3c9a10-aaaa-bbbb-cccc-000000001a2b")
    private val b = EndpointName.local("Nexa-Galaxy-9f8e", "7d21e5b2-aaaa-bbbb-cccc-000000009f8e")

    @Test
    fun `round-trips through the advertised name`() {
        assertEquals(a, EndpointName.decode(a.encode()))
    }

    @Test
    fun `exactly one phone of a pair initiates`() {
        assertNotEquals(EndpointName.shouldInitiate(a, b), EndpointName.shouldInitiate(b, a))
    }

    @Test
    fun `phones running the old app are always contacted`() {
        val old = EndpointName.decode("Nexa-Moto-77aa")
        assertEquals("", old.key)
        assertEquals("Nexa-Moto-77aa", old.name)
        assertTrue(EndpointName.shouldInitiate(a, old))
    }

    @Test
    fun `separator in a display name can't break parsing`() {
        val weird = EndpointName.local("Ravi|phone", "abc")
        assertEquals(weird, EndpointName.decode(weird.encode()))
    }
}
