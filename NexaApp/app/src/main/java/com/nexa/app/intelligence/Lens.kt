package com.nexa.app.intelligence

/**
 * NEXA Lens, on-device. A line-for-line port of backend/src/intelligence/lens.js
 * using the generated LensLexicon, so a phone with no Internet reads a post the
 * same way the server will. Deterministic rules — not machine learning.
 */
data class LensResult(
    val engine: String,
    val topic: String,
    val topics: List<String>,
    val intent: String,
    val severity: String,
    val sentiment: Double,
    val signalSuggested: Boolean,
    val keywords: List<String>,
    val explanation: String,
    val suggestedTitle: String,
)

object Lens {
    val SEVERITY_ORDER = listOf("LOW", "MODERATE", "HIGH", "CRITICAL")
    val INDUSTRIES: List<String> = LensLexicon.topics.keys.toList()

    private val nonWord = Regex("[^a-z0-9'\\s?]")
    private val spaces = Regex("\\s+")
    private val questionStart = Regex("^(does|is|are|can|anyone|who|what|when|where|why|how)\\b", RegexOption.IGNORE_CASE)
    private val trailingQuestion = Regex("\\?\\s*$")
    private val sentenceEnd = Regex("(?<=[.!?])\\s")

    private fun norm(s: String): String {
        val lowered = s.lowercase().replace('\u2019', '\'')
        return " " + lowered.replace(nonWord, " ").replace(spaces, " ") + " "
    }

    private fun hits(text: String, terms: List<String>) = terms.filter { text.contains(" $it ") }

    fun maxSeverity(a: String, b: String) = if (SEVERITY_ORDER.indexOf(a) >= SEVERITY_ORDER.indexOf(b)) a else b

    fun analyze(raw: String): LensResult {
        val text = norm(raw)
        val scored = LensLexicon.topics.entries
            .map { (topic, terms) -> topic to hits(text, terms) }
            .filter { it.second.isNotEmpty() }
            .sortedByDescending { it.second.size } // stable sort, same as JS Array.sort
        var topic = scored.firstOrNull()?.first ?: "GENERAL"

        val intentHits = LensLexicon.intents.mapValues { (_, v) -> hits(text, v) }
        val trimmed = raw.trim()
        val intent = when {
            intentHits["WARNING"].orEmpty().isNotEmpty() -> "WARNING"
            intentHits["COMPLAINT"].orEmpty().isNotEmpty() -> "COMPLAINT"
            intentHits["REQUEST"].orEmpty().isNotEmpty() -> "REQUEST"
            trailingQuestion.containsMatchIn(trimmed) || questionStart.containsMatchIn(trimmed) -> "QUESTION"
            intentHits["PRAISE"].orEmpty().isNotEmpty() -> "PRAISE"
            intentHits["IDEA"].orEmpty().isNotEmpty() -> "IDEA"
            else -> "OBSERVATION"
        }

        var severity = "LOW"
        for (level in listOf("CRITICAL", "HIGH", "MODERATE")) {
            if (hits(text, LensLexicon.severity[level].orEmpty()).isNotEmpty()) { severity = level; break }
        }
        if (intent == "PRAISE" || intent == "QUESTION") severity = if (severity == "CRITICAL") "HIGH" else "LOW"
        if (topic == "GENERAL" && SEVERITY_ORDER.indexOf(severity) >= 2 && intent != "PRAISE") topic = "SAFETY"

        val pos = hits(text, LensLexicon.positive).size
        val neg = hits(text, LensLexicon.negative).size
        val sentiment = if (pos + neg == 0) 0.0 else Math.round(((pos - neg).toDouble() / (pos + neg)) * 100) / 100.0

        val signalSuggested = topic != "GENERAL" &&
            (intent in setOf("WARNING", "COMPLAINT", "REQUEST") || SEVERITY_ORDER.indexOf(severity) >= 2)
        val keywords = scored.flatMap { it.second }.distinct().take(6)
        val label = topic.lowercase()
        val explanation = when {
            signalSuggested -> "May describe a real-world issue related to $label" +
                (if (keywords.isNotEmpty()) " (matched: ${keywords.joinToString(", ")})" else "")
            topic == "GENERAL" -> "Everyday social post"
            else -> "Talks about $label"
        }
        return LensResult(LensLexicon.VERSION, topic, scored.map { it.first }, intent, severity, sentiment,
            signalSuggested, keywords, explanation, suggestTitle(raw))
    }

    fun suggestTitle(raw: String): String {
        val first = raw.split(sentenceEnd).first().trim()
        return if (first.length > 80) first.take(77).trimEnd() + "…" else first
    }
}
