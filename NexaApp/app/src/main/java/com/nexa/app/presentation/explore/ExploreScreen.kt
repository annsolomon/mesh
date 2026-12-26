package com.nexa.app.presentation.explore

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Clear
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.data.remote.PulseDto
import com.nexa.app.data.remote.ResponsivenessDto
import com.nexa.app.data.remote.SearchDto
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Avatar
import com.nexa.app.presentation.components.Banner
import com.nexa.app.presentation.components.EmptyState
import com.nexa.app.presentation.components.FeedItem
import com.nexa.app.presentation.components.Line
import com.nexa.app.presentation.components.LoadingRow
import com.nexa.app.presentation.components.PostActions
import com.nexa.app.presentation.components.PostCard
import com.nexa.app.presentation.components.SectionTitle
import com.nexa.app.presentation.components.SeverityTag
import com.nexa.app.presentation.components.ShareBar
import com.nexa.app.presentation.components.StatTile
import com.nexa.app.presentation.components.Tag
import com.nexa.app.presentation.components.VerifiedBadge
import com.nexa.app.presentation.components.VoiceBars
import com.nexa.app.presentation.components.parseTime
import com.nexa.app.presentation.components.pretty
import com.nexa.app.presentation.components.toItem
import com.nexa.app.presentation.shareText
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

data class ExploreState(
    val window: String = "24h",
    val pulse: PulseDto? = null,
    val responsiveness: ResponsivenessDto? = null,
    val loading: Boolean = false,
    val offline: Boolean = false,
    val query: String = "",
    val results: SearchDto? = null,
    val searching: Boolean = false,
)

class ExploreViewModel(private val locator: ServiceLocator) : NxViewModel() {
    val state = MutableStateFlow(ExploreState())
    private var searchJob: Job? = null

    fun load(window: String = state.value.window) {
        state.value = state.value.copy(window = window, loading = true)
        launchSafe({ state.value = state.value.copy(loading = false, offline = true) }) {
            val p = locator.cloud.pulse(window)
            val r = runCatching { locator.cloud.responsiveness() }.getOrNull()
            state.value = state.value.copy(pulse = p.value, responsiveness = r?.value, loading = false, offline = p.fromCache)
        }
    }

    fun search(q: String) {
        state.value = state.value.copy(query = q)
        searchJob?.cancel()
        if (q.isBlank()) { state.value = state.value.copy(results = null, searching = false); return }
        searchJob = launchSafe({ state.value = state.value.copy(searching = false) }) {
            delay(300) // debounce keystrokes
            state.value = state.value.copy(searching = true)
            val r = locator.cloud.search(q.trim())
            state.value = state.value.copy(results = r, searching = false)
        }
    }
}

@Composable
fun ExploreScreen(onOpenPost: (FeedItem) -> Unit, onOpenProfile: (String) -> Unit, onOpenCase: (String) -> Unit) {
    val locator = LocalLocator.current
    val vm: ExploreViewModel = viewModel { ExploreViewModel(locator) }
    Messages(vm)
    val s by vm.state.collectAsState()
    val context = LocalContext.current
    LaunchedEffect(Unit) { if (s.pulse == null) vm.load() }
    val actions = PostActions(onOpen = onOpenPost, onAuthor = { onOpenProfile(it.handle) }, onShare = { shareText(context, it) }, onCase = onOpenCase)

    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        TextField(
            value = s.query,
            onValueChange = vm::search,
            placeholder = { Text("Search people, posts, cases, organisations") },
            leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null, tint = Nx.Muted) },
            trailingIcon = { if (s.query.isNotEmpty()) IconButton(onClick = { vm.search("") }) { Icon(Icons.Outlined.Clear, contentDescription = "Clear") } },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { vm.search(s.query) }),
            shape = RoundedCornerShape(50),
            colors = TextFieldDefaults.colors(
                focusedContainerColor = Nx.Raised, unfocusedContainerColor = Nx.Raised,
                focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, cursorColor = Nx.Violet,
            ),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        )
        Line()
        if (s.query.isNotBlank()) {
            SearchResults(s, actions, onOpenProfile, onOpenCase)
        } else {
            PulseBody(s, onWindow = { vm.load(it) }, onOpenCase = onOpenCase, onRetry = { vm.load() })
        }
    }
}

@Composable
private fun SearchResults(s: ExploreState, actions: PostActions, onOpenProfile: (String) -> Unit, onOpenCase: (String) -> Unit) {
    val r = s.results
    LazyColumn(Modifier.fillMaxSize()) {
        if (s.searching) item { LoadingRow() }
        if (r != null) {
            if (r.people.isNotEmpty()) item { SectionTitle("People") }
            items(r.people, key = { "u" + it.id }) { u ->
                Row(Modifier.fillMaxWidth().clickable { onOpenProfile(u.handle) }.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(u.name, u.id)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(u.name, style = MaterialTheme.typography.titleSmall)
                            if (u.verified) { Spacer(Modifier.width(4.dp)); VerifiedBadge() }
                        }
                        Text("@${u.handle}", color = Nx.Muted, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            if (r.entities.isNotEmpty()) item { SectionTitle("Organisations") }
            items(r.entities, key = { "e" + it.id }) { e ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(e.name, e.id)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) { Text(e.name, style = MaterialTheme.typography.titleSmall); Spacer(Modifier.width(4.dp)); VerifiedBadge() }
                        Text("${pretty(e.industry)} · ${e.serviceArea}", color = Nx.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
            if (r.cases.isNotEmpty()) item { SectionTitle("Cases") }
            items(r.cases, key = { "c" + it.id }) { c ->
                Column(Modifier.fillMaxWidth().clickable { onOpenCase(c.id) }.padding(horizontal = 16.dp, vertical = 10.dp)) {
                    Text("#${c.caseNo} · ${c.title}", style = MaterialTheme.typography.titleSmall)
                    Text("${pretty(c.status)} · ${c.independentReports} voices · ${pretty(c.category)}", color = Nx.Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
            if (r.posts.isNotEmpty()) item { SectionTitle("Posts") }
            items(r.posts, key = { "p" + it.id }) { PostCard(it.toItem(), actions) }
            if (r.people.isEmpty() && r.posts.isEmpty() && r.cases.isEmpty() && r.entities.isEmpty() && !s.searching) {
                item { EmptyState("No results for \"${s.query}\"", "Try a place, a topic or a handle.") }
            }
        }
    }
}

@Composable
private fun PulseBody(s: ExploreState, onWindow: (String) -> Unit, onOpenCase: (String) -> Unit, onRetry: () -> Unit) {
    val p = s.pulse
    LazyColumn(Modifier.fillMaxSize()) {
        if (s.offline) item { Banner("Offline · showing the last pulse this phone saw", Nx.Warn, "Retry", onRetry) }
        item {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                Text("Opinion Pulse", style = MaterialTheme.typography.headlineMedium)
                Text(
                    "What people are raising, counted by distinct voices — not likes or reach. A quiet voice about a broken bridge counts as much as a viral one.",
                    style = MaterialTheme.typography.bodyMedium, color = Nx.Muted,
                )
                Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("24h" to "24 hours", "7d" to "7 days", "30d" to "30 days").forEach { (k, label) ->
                        FilterChip(
                            selected = s.window == k, onClick = { onWindow(k) }, label = { Text(label) },
                            colors = FilterChipDefaults.filterChipColors(selectedContainerColor = Nx.VioletSoft, selectedLabelColor = Nx.Text),
                        )
                    }
                }
            }
        }
        if (p == null) {
            item { if (s.loading) LoadingRow() else EmptyState("Pulse unavailable", "Connect to the Internet to see what the community is raising.", action = "Retry", onAction = onRetry) }
        } else {
            item {
                Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    StatTile("Voices", p.totals.voices.toString(), Modifier.weight(1f))
                    StatTile("Raising issues", p.totals.issuePosts.toString(), Modifier.weight(1f), accent = Nx.Warn)
                    StatTile("Via mesh", "${(p.totals.meshShare * 100).roundToInt()}%", Modifier.weight(1f), accent = Nx.Violet)
                }
            }
            item {
                Column(Modifier.padding(16.dp).clip(RoundedCornerShape(16.dp)).background(Nx.Surface).border(0.6.dp, Nx.Line, RoundedCornerShape(16.dp)).padding(14.dp)) {
                    Text("Voices per ${p.bucket}", style = MaterialTheme.typography.titleSmall)
                    Spacer(Modifier.height(10.dp))
                    VoiceBars(p.series.map { it.voices }, p.series.map { it.peak })
                    Spacer(Modifier.height(6.dp))
                    Row { Tag("PEAK", Nx.Violet, Nx.VioletSoft); Spacer(Modifier.width(6.dp)); Text("= unusual spike vs. recent baseline", style = MaterialTheme.typography.bodySmall, color = Nx.Muted) }
                }
            }
            if (p.peaks.isNotEmpty()) {
                item { SectionTitle("Peaks") }
                items(p.peaks.reversed(), key = { it.bucket }) { pk ->
                    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(peakTime(pk.bucket), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                            Tag("${pk.voices} voices · ${"%.1f".format(Locale.ROOT, pk.z)}σ", Nx.Violet, Nx.VioletSoft)
                        }
                        Text(
                            "Usually ~${"%.1f".format(Locale.ROOT, pk.baseline)}. Driven by " +
                                pk.drivers.joinToString(", ") { d -> pretty(d.topic).lowercase() + (d.place?.let { " at $it" } ?: "") + " (${d.voices})" },
                            style = MaterialTheme.typography.bodyMedium, color = Nx.Muted,
                        )
                    }
                    Line()
                }
            }
            item { SectionTitle("What people are raising") }
            items(p.topics.take(9), key = { "t" + it.topic }) { t ->
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(pretty(t.topic), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                        Text("${t.voices} voices", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
                        Spacer(Modifier.width(8.dp))
                        Momentum(t.momentum)
                    }
                    Spacer(Modifier.height(6.dp))
                    ShareBar(t.shareOfVoice.toFloat())
                    if (t.issuePosts > 0) Text("${t.issuePosts} posts describe a possible issue", style = MaterialTheme.typography.bodySmall, color = Nx.Warn, modifier = Modifier.padding(top = 4.dp))
                }
            }
            if (p.places.isNotEmpty()) {
                item { SectionTitle("Places") }
                items(p.places, key = { "pl" + it.place }) { pl ->
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("📍 ${pl.place}", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        Text("${pl.voices} voices", color = Nx.Muted, style = MaterialTheme.typography.bodySmall)
                        if (pl.issuePosts > 0) { Spacer(Modifier.width(8.dp)); Tag("${pl.issuePosts} issues", Nx.Warn, Nx.Warn.copy(alpha = 0.12f)) }
                    }
                }
            }
        }
        s.responsiveness?.let { r ->
            item { SectionTitle("Is anyone listening?") }
            item {
                Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    StatTile("Got a response", "${(r.responseRate * 100).roundToInt()}%", Modifier.weight(1f), hint = r.medianHoursToRespond?.let { "typically in ${it}h" })
                    StatTile("Resolved", "${(r.resolutionRate * 100).roundToInt()}%", Modifier.weight(1f), accent = Nx.Ok, hint = r.medianHoursToResolve?.let { "typically in ${it}h" })
                }
            }
            if (r.unheard.isNotEmpty()) {
                item { Text("Still waiting for any response", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp)) }
                items(r.unheard, key = { "un" + it.id }) { c ->
                    Row(Modifier.fillMaxWidth().clickable { onOpenCase(c.id) }.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(c.title, style = MaterialTheme.typography.titleSmall)
                            Text("${c.independentReports} voices · ${c.place}", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
                        }
                        SeverityTag(c.severity)
                    }
                }
            }
            item { Text(r.note, style = MaterialTheme.typography.bodySmall, color = Nx.Muted, modifier = Modifier.padding(16.dp)) }
        }
        if (p != null) item { Text(p.method, style = MaterialTheme.typography.bodySmall, color = Nx.Muted, modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 24.dp)) }
    }
}

@Composable
private fun Momentum(m: Double) {
    val pct = (m * 100).roundToInt()
    when {
        pct > 0 -> Tag("▲ $pct%", Nx.Ok, Nx.Ok.copy(alpha = 0.12f))
        pct < 0 -> Tag("▼ ${-pct}%", Nx.Danger, Nx.Danger.copy(alpha = 0.12f))
        else -> Tag("steady")
    }
}

private fun peakTime(iso: String): String =
    SimpleDateFormat("EEE d MMM, HH:mm", Locale.getDefault()).format(Date(parseTime(iso)))
