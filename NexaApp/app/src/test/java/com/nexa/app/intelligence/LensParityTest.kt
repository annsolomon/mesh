package com.nexa.app.intelligence

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The phone must read a post exactly like the server does. shared/lens-fixtures.json is
 * generated from the server classifier (backend: npm run lexicon); this test replays it.
 */
class LensParityTest {

    private fun fixtures(): File {
        var dir: File? = File("").absoluteFile
        while (dir != null) {
            val f = File(dir, "shared/lens-fixtures.json")
            if (f.exists()) return f
            dir = dir.parentFile
        }
        error("shared/lens-fixtures.json not found above ${File("").absolutePath}")
    }

    @Test
    fun `on-device Lens matches the server on every fixture`() {
        val root = Json.parseToJsonElement(fixtures().readText()).jsonObject
        assertEquals(root["engine"]!!.jsonPrimitive.content, LensLexicon.VERSION)
        val cases = root["cases"]!!.jsonArray
        assertTrue(cases.size >= 20)
        for (c in cases) {
            val o = c.jsonObject
            val text = o["text"]!!.jsonPrimitive.content
            val r = Lens.analyze(text)
            assertEquals("topic: $text", o["topic"]!!.jsonPrimitive.content, r.topic)
            assertEquals("topics: $text", o["topics"]!!.jsonArray.map { it.jsonPrimitive.content }, r.topics)
            assertEquals("intent: $text", o["intent"]!!.jsonPrimitive.content, r.intent)
            assertEquals("severity: $text", o["severity"]!!.jsonPrimitive.content, r.severity)
            assertEquals("sentiment: $text", o["sentiment"]!!.jsonPrimitive.double, r.sentiment, 0.0001)
            assertEquals("signal: $text", o["signalSuggested"]!!.jsonPrimitive.boolean, r.signalSuggested)
            assertEquals("keywords: $text", o["keywords"]!!.jsonArray.map { it.jsonPrimitive.content }, r.keywords)
            assertEquals("title: $text", o["suggestedTitle"]!!.jsonPrimitive.content, r.suggestedTitle)
        }
    }

    @Test
    fun `a post is only a suggestion, never a signal by itself`() {
        val r = Lens.analyze("Bridge is broken and dangerous, please fix")
        assertTrue(r.signalSuggested)
        assertTrue(r.explanation.startsWith("May describe"))
    }
}
